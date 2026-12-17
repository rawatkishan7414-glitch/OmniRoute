import * as vscode from "vscode";
import * as https from "https";
import * as http from "http";
import { execFile } from "child_process";

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  time: number;
  usage?: { input: number; output: number; cached: number };
};
type ChatSession = { id: string; title: string; updated: number; messages: ChatMessage[] };
const HISTORY_KEY = "omniroute.history.v1";
const USAGE_KEY = "omniroute.usage.v1";

export function activate(context: vscode.ExtensionContext) {
  const provider = new ChatViewProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("omniroute.chatView", provider),
    vscode.commands.registerCommand("omniroute.openChat", () =>
      vscode.commands.executeCommand("omniroute.chatView.focus")
    ),
    vscode.commands.registerCommand("omniroute.startServer", () => startOmniRoute()),
    vscode.commands.registerCommand("omniroute.stopServer", () => stopOmniRoute())
  );
}
export function deactivate() {}

function requestJson(
  url: string,
  method: string,
  headers: Record<string, string> = {},
  body?: string
): Promise<any> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, { method, headers, timeout: 120000 }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        try {
          const parsed = data ? JSON.parse(data) : {};
          if ((res.statusCode || 500) >= 400)
            reject(
              new Error(parsed.error?.message || `HTTP ${res.statusCode}: ${data.slice(0, 500)}`)
            );
          else resolve(parsed);
        } catch {
          reject(new Error(`Invalid server response: ${data.slice(0, 300)}`));
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("Request timed out")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
function baseUrl(): string {
  return vscode.workspace
    .getConfiguration("omniroute")
    .get<string>("baseUrl", "http://localhost:20128/v1")
    .replace(/\/+$/, "");
}
async function apiKey(context: vscode.ExtensionContext): Promise<string> {
  let key = await context.secrets.get("omniroute.apiKey");
  if (!key) {
    key = await vscode.window.showInputBox({
      prompt: "Enter your OmniRoute API key (stored securely in VS Code SecretStorage)",
      password: true,
      ignoreFocusOut: true,
    });
    if (!key) throw new Error("API key was not provided.");
    await context.secrets.store("omniroute.apiKey", key);
  }
  return key;
}
async function startOmniRoute() {
  if (process.platform !== "win32") {
    vscode.window.showWarningMessage("Start Menu launch is currently implemented for Windows.");
    return;
  }
  const name = vscode.workspace
    .getConfiguration("omniroute")
    .get<string>("startMenuName", "OmniRoute");
  const ps = `$roots=@("$env:APPDATA\\\\Microsoft\\\\Windows\\\\Start Menu\\\\Programs","$env:ProgramData\\\\Microsoft\\\\Windows\\\\Start Menu\\\\Programs"); $shortcut=Get-ChildItem $roots -Filter "*.lnk" -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.BaseName -like "*${name.replace(/'/g, "''")}*" } | Select-Object -First 1; if($shortcut){ Start-Process -FilePath $shortcut.FullName; exit 0 } else { Write-Error "No Start Menu shortcut matching ${name.replace(/'/g, "''")} was found"; exit 2 }`;
  execFile(
    "powershell.exe",
    ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps],
    { windowsHide: true },
    (err, stdout, stderr) => {
      const output = [stderr, stdout]
        .map((s) => String(s ?? "").trim())
        .filter(Boolean)
        .join(" | ");
      if (err)
        vscode.window.showErrorMessage(
          `Could not launch OmniRoute from Start Menu. Check setting omniroute.startMenuName. ${output || err.message}`
        );
      else
        vscode.window.showInformationMessage(
          `OmniRoute launch requested. Checking connection…${output ? ` (${output})` : ""}`
        );
    }
  );
}
async function stopOmniRoute() {
  vscode.window.showWarningMessage(
    "Safe stop is not enabled: OmniRoute may be managed by another launcher. Close it from its own app to avoid stopping the wrong process."
  );
}
class ChatViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  constructor(private context: vscode.ExtensionContext) {}
  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = this.html();
    view.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (msg.type === "send") await this.send(String(msg.text || ""));
        if (msg.type === "new") await this.newChat();
        if (msg.type === "history") await this.showHistory();
        if (msg.type === "openHistory") await this.openHistory(String(msg.id));
        if (msg.type === "deleteHistory") await this.deleteHistory(String(msg.id));
        if (msg.type === "clearKey") {
          await this.context.secrets.delete("omniroute.apiKey");
          this.post({ type: "notice", text: "Saved API key cleared." });
        }
        if (msg.type === "connect") await this.checkConnection();
      } catch (e: any) {
        this.post({ type: "error", text: e.message || String(e) });
      }
    });
    this.post({ type: "init", sessions: this.sessions(), usage: this.usage() });
  }
  private sessions(): ChatSession[] {
    return this.context.globalState.get<ChatSession[]>(HISTORY_KEY, []);
  }
  private usage(): any {
    return this.context.globalState.get<any>(USAGE_KEY, {
      input: 0,
      output: 0,
      cached: 0,
      requests: 0,
    });
  }
  private currentId?: string;
  private post(data: any) {
    this.view?.webview.postMessage(data);
  }
  private async checkConnection() {
    const key = await apiKey(this.context);
    const models = await requestJson(`${baseUrl()}/models`, "GET", {
      Authorization: `Bearer ${key}`,
    });
    const list = (models.data || []).map((m: any) => m.id).filter(Boolean);
    this.post({
      type: "connected",
      models: list,
      selected:
        vscode.workspace.getConfiguration("omniroute").get<string>("model", "") ||
        list[0] ||
        "server default",
    });
  }
  private async newChat() {
    this.currentId = undefined;
    this.post({ type: "conversation", messages: [] });
  }
  private async send(text: string) {
    if (!text.trim()) return;
    const key = await apiKey(this.context);
    const sessions = this.sessions();
    let session = sessions.find((s) => s.id === this.currentId);
    if (!session) {
      session = {
        id: String(Date.now()),
        title: text.trim().slice(0, 60),
        updated: Date.now(),
        messages: [],
      };
      sessions.unshift(session);
      this.currentId = session.id;
    }
    session.messages.push({ role: "user", content: text, time: Date.now() });
    this.post({ type: "userMessage", text });
    const configured = vscode.workspace
      .getConfiguration("omniroute")
      .get<string>("model", "")
      .trim();
    let model = configured;
    if (!model) {
      const models = await requestJson(`${baseUrl()}/models`, "GET", {
        Authorization: `Bearer ${key}`,
      });
      model = (models.data || [])[0]?.id;
    }
    const payload: any = {
      messages: session.messages.map((m) => ({ role: m.role, content: m.content })),
      stream: false,
    };
    if (model) payload.model = model;
    const result = await requestJson(
      `${baseUrl()}/chat/completions`,
      "POST",
      { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      JSON.stringify(payload)
    );
    const answer = result.choices?.[0]?.message?.content;
    if (typeof answer !== "string")
      throw new Error(
        "OmniRoute returned no assistant message. Check the selected model and API compatibility."
      );
    const u = result.usage || {};
    const input = Number(u.prompt_tokens || u.input_tokens || 0),
      output = Number(u.completion_tokens || u.output_tokens || 0);
    const cached = Number(
      u.prompt_tokens_details?.cached_tokens || u.input_tokens_details?.cached_tokens || 0
    );
    session.messages.push({
      role: "assistant",
      content: answer,
      time: Date.now(),
      usage: { input, output, cached },
    });
    session.updated = Date.now();
    sessions.sort((a, b) => b.updated - a.updated);
    await this.context.globalState.update(HISTORY_KEY, sessions);
    const totals = this.usage();
    totals.input += input;
    totals.output += output;
    totals.cached += cached;
    totals.requests += 1;
    await this.context.globalState.update(USAGE_KEY, totals);
    this.post({
      type: "assistantMessage",
      text: answer,
      usage: { input, output, cached },
      model: model || "server default",
      totals,
    });
    this.post({ type: "history", sessions });
  }
  private async showHistory() {
    this.post({ type: "history", sessions: this.sessions() });
  }
  private async openHistory(id: string) {
    const s = this.sessions().find((x) => x.id === id);
    if (!s) return;
    this.currentId = id;
    this.post({ type: "conversation", messages: s.messages });
  }
  private async deleteHistory(id: string) {
    await this.context.globalState.update(
      HISTORY_KEY,
      this.sessions().filter((s) => s.id !== id)
    );
    this.post({ type: "history", sessions: this.sessions() });
  }
  private html() {
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>
  body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:10px}button{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;padding:7px 10px;cursor:pointer;border-radius:4px;margin:2px}button.secondary{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}textarea{width:100%;box-sizing:border-box;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border);padding:8px;resize:vertical}#messages{display:flex;flex-direction:column;gap:8px;margin:12px 0}.msg{white-space:pre-wrap;overflow-wrap:anywhere;padding:9px;border-radius:6px;background:var(--vscode-editor-inactiveSelectionBackground)}.meta{font-size:11px;color:var(--vscode-descriptionForeground)}.panel{border:1px solid var(--vscode-panel-border);border-radius:6px;padding:9px;margin:9px 0}.row{display:flex;gap:5px;flex-wrap:wrap;align-items:center}.hidden{display:none}.historyItem{display:flex;justify-content:space-between;gap:4px;padding:6px;border-bottom:1px solid var(--vscode-panel-border)}.error{color:var(--vscode-errorForeground)}</style></head><body>
  <div class="row"><strong>OmniRoute AI</strong><span id="status" class="meta">Not connected</span></div>
  <div class="row"><button id="start">Start OmniRoute</button><button class="secondary" id="connect">Connect</button><button class="secondary" id="new">New chat</button><button class="secondary" id="historyBtn">History</button></div>
  <div class="panel"><strong>Token usage</strong><div class="row"><span>Input: <b id="input">0</b></span><span>Output: <b id="output">0</b></span><span>Total: <b id="total">0</b></span></div><div class="meta">Cached input tokens reported by server: <b id="cached">0</b>. This is not a guaranteed token-savings figure.</div></div>
  <div id="messages"></div><div class="row"><textarea id="prompt" rows="3" placeholder="Ask a question or paste code…"></textarea></div><div class="row"><button id="send">Send</button><span id="model" class="meta">Model: automatic</span></div>
  <div id="history" class="panel hidden"><strong>Saved chat history</strong><div id="historyList"></div></div><div id="notice" class="meta"></div>
  <script>
  const vscode=acquireVsCodeApi();const $=id=>document.getElementById(id);let sessions=[];
  function msg(role,text,meta=''){const d=document.createElement('div');d.className='msg';const b=document.createElement('b');b.textContent=role;const p=document.createElement('div');p.textContent=text;d.append(b,p);if(meta){const m=document.createElement('div');m.className='meta';m.textContent=meta;d.append(m)}$('messages').append(d)}
  function usage(u){$('input').textContent=u.input.toLocaleString();$('output').textContent=u.output.toLocaleString();$('total').textContent=(u.input+u.output).toLocaleString();$('cached').textContent=u.cached.toLocaleString()}
  function renderHistory(){const list=$('historyList');list.replaceChildren();sessions.forEach(s=>{const r=document.createElement('div');r.className='historyItem';const open=document.createElement('button');open.className='secondary';open.textContent=s.title;open.onclick=()=>vscode.postMessage({type:'openHistory',id:s.id});const del=document.createElement('button');del.className='secondary';del.textContent='Delete';del.onclick=()=>vscode.postMessage({type:'deleteHistory',id:s.id});r.append(open,del);list.append(r)})}
  $('send').onclick=()=>{const t=$('prompt').value.trim();if(!t)return;$('prompt').value='';vscode.postMessage({type:'send',text:t})};
  $('prompt').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();$('send').click()}});
  $('start').onclick=()=>vscode.postMessage({type:'start'});$('connect').onclick=()=>vscode.postMessage({type:'connect'});$('new').onclick=()=>vscode.postMessage({type:'new'});$('historyBtn').onclick=()=>$('history').classList.toggle('hidden');
  window.addEventListener('message',e=>{const m=e.data;if(m.type==='init'){sessions=m.sessions||[];renderHistory();usage(m.usage||{input:0,output:0,cached:0})}
  if(m.type==='userMessage')msg('You',m.text);if(m.type==='assistantMessage'){msg('Assistant',m.text,'Model: '+m.model+' · Input: '+m.usage.input+' · Output: '+m.usage.output+' · Cached input: '+m.usage.cached);usage(m.totals);$('model').textContent='Model: '+m.model}
  if(m.type==='conversation'){$('messages').replaceChildren();(m.messages||[]).forEach(x=>msg(x.role==='user'?'You':'Assistant',x.content,x.usage?'Input: '+x.usage.input+' · Output: '+x.usage.output:''))}
  if(m.type==='history'){sessions=m.sessions||[];renderHistory()}if(m.type==='connected'){$('status').textContent='Connected';$('model').textContent='Model: '+m.selected; $('notice').textContent='Available models: '+m.models.join(', ')}
  if(m.type==='error'){$('notice').textContent=m.text;$('notice').className='meta error'}if(m.type==='notice')$('notice').textContent=m.text});
  </script></body></html>`;
  }
}
