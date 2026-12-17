# OmniRoute VS Code Chatbot

A starter VS Code extension for Windows that connects to an OpenAI-compatible OmniRoute API.

## Features

- VS Code sidebar chat UI
- Start OmniRoute by finding a matching Windows Start Menu `.lnk` shortcut (hidden PowerShell process; no visible terminal)
- Connect to `http://localhost:20128/v1`
- Automatically discovers the first model returned by `/models` when no model override is configured
- Input/output token counts from API usage metadata
- Cached input token reporting when OmniRoute provides it
- Persistent chat history and usage totals in VS Code extension storage
- API key stored in VS Code SecretStorage

## Important limitations

- This is a starter implementation, not a verified integration with every OmniRoute version.
- Automatic model selection chooses the first model returned by `/models`; intelligent task-based routing and fallback require OmniRoute-side router support/configuration.
- Token savings cannot be truthfully calculated from total token counts alone. The extension reports cached input tokens only when the server returns cache usage metadata.
- The Start button searches for a Start Menu shortcut whose name matches `omniroute.startMenuName`. If your shortcut is named differently, change that setting in VS Code Settings.
- Stop is intentionally not implemented to avoid killing an unrelated or shared process.
- The extension expects OpenAI-compatible `/models` and `/chat/completions` endpoints.

## Build on Windows

1. Install Node.js LTS and Git if needed.
2. Open this folder in VS Code.
3. Open a terminal once for building the extension (runtime use does not require a terminal).
4. Run:
   ```powershell
   npm install
   npm run compile
   ```
5. Press `F5` to launch an Extension Development Host.
6. Click the OmniRoute icon in the Activity Bar.
7. Click **Start OmniRoute**, then **Connect**. Enter your OmniRoute API key when prompted.

To package as a `.vsix`, install the VS Code Extension Manager (`vsce`) and run `vsce package`.

## Configuration

- `omniroute.baseUrl`: default `http://localhost:20128/v1`
- `omniroute.model`: leave blank for first available model, or specify a model ID
- `omniroute.startMenuName`: default `OmniRoute`

## Security

Do not paste API keys into source files or commit them. Use the extension's secure API-key prompt. If a key was previously exposed in chat, rotate it in OmniRoute.
