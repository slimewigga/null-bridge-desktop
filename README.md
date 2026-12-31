# NULL Bridge Desktop

NULL Bridge runs a constrained text-editing workflow on Windows. A private GitHub repository carries the queue. OpenCode runs in Windows Sandbox and the host brokers requests to OpenRouter free. Desktop shows the proposed change for review.

## Windows preview

1. Use Windows x64 with Windows Sandbox enabled, and install OpenCode Desktop from its official distribution.
2. Extract the portable Development ZIP and open **NULL Bridge Development.exe**.
3. In **Settings**, configure a dedicated private GitHub repository with Issues enabled and the authorized GitHub account. Save its token and your OpenRouter key in Desktop. Select the installed **opencode-cli.exe** and check the configuration.
4. Create a synthetic one-file project in **Projects**. Review and grant access to that project.
5. Check OpenRouter free while the queue is stopped. After a successful check, start the queue and send a TASK followed by PREVIEW using the [controller protocol](README-DEV22.md). Review the result in **Tasks**.

Provider responses are proposals. Review the diff before approving changes. Use a disposable project for the first run.

## Build from source

Use the Windows x64 Node.js 22.22.0 binary required by the packaging script. From the repository directory, run:

```powershell
npm ci
npm --prefix desktop ci
node desktop/node_modules/electron/install.js
./desktop/build-demo.ps1 -Development -PortableZip
```

The script verifies the packaged files and prints the ZIP path and SHA-256. Keep credentials, databases, logs and local profiles outside the source checkout. The first preview release covers one text file per task and the OpenRouter free route.
