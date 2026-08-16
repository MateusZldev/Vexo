const WebSocket = require("ws");
const readline = require("readline");

const userId = process.argv[2];
const userName = process.argv[3] || userId;

if (!userId) {
    console.log("Uso:");
    console.log("node test-client.js @100 Mateus");
    process.exit(1);
}

const ws = new WebSocket("ws://127.0.0.1:3000");

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: `${userName}> `
});

ws.on("open", () => {
    console.log("");
    console.log("================================");
    console.log(`VEXO CLIENTE - ${userName}`);
    console.log(`ID: ${userId}`);
    console.log("================================");

    ws.send(JSON.stringify({
        type: "login",
        userId
    }));

    rl.prompt();
});

ws.on("message", (data) => {
    try {
        const message = JSON.parse(data.toString());

        if (message.type === "message") {
            console.log("");
            console.log(`[${message.fromName} ${message.from}] ${message.text}`);
            rl.prompt();
            return;
        }

        if (message.type === "login_success") {
            console.log(`[LOGIN] Conectado como ${message.user.name}`);
            rl.prompt();
            return;
        }

        if (message.type === "presence") {
            console.log(
                `[PRESENÇA] ${message.userId}: ${
                    message.online ? "ONLINE" : "OFFLINE"
                }`
            );
            rl.prompt();
            return;
        }

        if (message.type === "message_sent") {
            console.log("[ENTREGUE]");
            rl.prompt();
            return;
        }

        if (message.type === "message_pending") {
            console.log("[PENDENTE] Destinatário offline");
            rl.prompt();
            return;
        }

        if (message.type === "error") {
            console.log(`[ERRO] ${message.error}`);
            rl.prompt();
            return;
        }

        console.log("[SERVIDOR]", message);
        rl.prompt();

    } catch {
        console.log("[DADOS]", data.toString());
        rl.prompt();
    }
});

ws.on("close", () => {
    console.log("");
    console.log("[VEXO] Conexão encerrada.");
    process.exit();
});

ws.on("error", (error) => {
    console.log(`[ERRO WS] ${error.message}`);
});

rl.on("line", (text) => {
    text = text.trim();

    if (!text) {
        rl.prompt();
        return;
    }

    /*
     * Formato:
     * @101 Olá!
     */

    const space = text.indexOf(" ");

    if (space === -1) {
        console.log("Use: @101 mensagem");
        rl.prompt();
        return;
    }

    const target = text.substring(0, space);
    const messageText = text.substring(space + 1);

    ws.send(JSON.stringify({
        type: "message",
        to: target,
        text: messageText
    }));

    rl.prompt();
});
