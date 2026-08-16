const express = require("express");
const http = require("http");
const cors = require("cors");
const { WebSocketServer } = require("ws");
const { randomUUID } = require("crypto");

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

/*
 * ============================================================
 * VEXO SERVER
 * Primeira versão de testes
 * ============================================================
 */

const users = new Map();
const connections = new Map();

/*
 * ------------------------------------------------------------
 * GERADOR DE ID VEXO
 * ------------------------------------------------------------
 */

let nextUserId = 100;

function generateUserId() {
    const id = `@${nextUserId}`;
    nextUserId++;
    return id;
}

/*
 * ------------------------------------------------------------
 * API
 * ------------------------------------------------------------
 */

app.get("/", (req, res) => {
    res.json({
        app: "Vexo",
        status: "online",
        version: "0.1.0",
        server: "Vexo Messenger Server"
    });
});

app.get("/api/status", (req, res) => {
    res.json({
        status: "online",
        users: users.size,
        connections: connections.size,
        uptime: process.uptime()
    });
});

/*
 * ------------------------------------------------------------
 * CRIAR USUÁRIO
 * ------------------------------------------------------------
 */

app.post("/api/users", (req, res) => {
    const { name } = req.body;

    if (!name || typeof name !== "string") {
        return res.status(400).json({
            error: "Nome obrigatório"
        });
    }

    const userId = generateUserId();

    const user = {
        id: userId,
        name: name.trim(),
        createdAt: new Date().toISOString(),
        online: false
    };

    users.set(userId, user);

    console.log(`[USUÁRIO] ${userId} - ${user.name}`);

    res.status(201).json(user);
});

/*
 * ------------------------------------------------------------
 * LISTAR USUÁRIOS
 * ------------------------------------------------------------
 */

app.get("/api/users", (req, res) => {
    res.json(Array.from(users.values()));
});

/*
 * ------------------------------------------------------------
 * BUSCAR USUÁRIO
 * ------------------------------------------------------------
 */

app.get("/api/users/:id", (req, res) => {
    const user = users.get(req.params.id);

    if (!user) {
        return res.status(404).json({
            error: "Usuário não encontrado"
        });
    }

    res.json(user);
});

/*
 * ------------------------------------------------------------
 * WEBSOCKET
 * ------------------------------------------------------------
 */

const wss = new WebSocketServer({
    server
});

function send(ws, data) {
    if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(data));
    }
}

function broadcast(data, except = null) {
    for (const [userId, ws] of connections.entries()) {
        if (ws !== except && ws.readyState === ws.OPEN) {
            send(ws, data);
        }
    }
}

wss.on("connection", (ws) => {
    const connectionId = randomUUID();

    console.log(`[WS] Nova conexão: ${connectionId}`);

    ws.connectionId = connectionId;
    ws.userId = null;

    send(ws, {
        type: "connected",
        connectionId
    });

    ws.on("message", (raw) => {
        let message;

        try {
            message = JSON.parse(raw.toString());
        } catch {
            return send(ws, {
                type: "error",
                error: "JSON inválido"
            });
        }

        /*
         * ----------------------------------------------------
         * LOGIN DA CONEXÃO
         * ----------------------------------------------------
         */

        if (message.type === "login") {
            const userId = message.userId;

            if (!users.has(userId)) {
                return send(ws, {
                    type: "error",
                    error: "Usuário não encontrado"
                });
            }

            ws.userId = userId;

            connections.set(userId, ws);

            const user = users.get(userId);

            user.online = true;

            send(ws, {
                type: "login_success",
                user
            });

            broadcast({
                type: "presence",
                userId,
                online: true
            }, ws);

            console.log(`[ONLINE] ${userId} - ${user.name}`);

            return;
        }

        /*
         * ----------------------------------------------------
         * MENSAGEM
         * ----------------------------------------------------
         */

        if (message.type === "message") {
            if (!ws.userId) {
                return send(ws, {
                    type: "error",
                    error: "Você precisa fazer login"
                });
            }

            const sender = users.get(ws.userId);

            const targetId = message.to;

            if (!targetId || !users.has(targetId)) {
                return send(ws, {
                    type: "error",
                    error: "Destinatário não encontrado"
                });
            }

            const messageData = {
                type: "message",
                id: randomUUID(),
                from: ws.userId,
                fromName: sender.name,
                to: targetId,
                text: String(message.text || ""),
                timestamp: new Date().toISOString()
            };

            const targetSocket = connections.get(targetId);

            /*
             * Destinatário online
             */

            if (targetSocket) {
                send(targetSocket, messageData);

                send(ws, {
                    type: "message_sent",
                    message: messageData
                });

                console.log(
                    `[MSG] ${ws.userId} -> ${targetId}: ${messageData.text}`
                );
            } else {
                /*
                 * Futuramente:
                 * armazenar mensagem offline.
                 */

                send(ws, {
                    type: "message_pending",
                    message: messageData
                });

                console.log(
                    `[MSG OFFLINE] ${ws.userId} -> ${targetId}`
                );
            }

            return;
        }

        /*
         * ----------------------------------------------------
         * PING
         * ----------------------------------------------------
         */

        if (message.type === "ping") {
            send(ws, {
                type: "pong",
                timestamp: Date.now()
            });

            return;
        }

        /*
         * ----------------------------------------------------
         * CHAMADAS
         *
         * Nesta primeira versão somente sinalização.
         * O áudio/vídeo será implementado posteriormente
         * usando WebRTC.
         * ----------------------------------------------------
         */

        if (
            message.type === "call_offer" ||
            message.type === "call_answer" ||
            message.type === "call_ice" ||
            message.type === "call_end"
        ) {
            if (!ws.userId) {
                return send(ws, {
                    type: "error",
                    error: "Você precisa fazer login"
                });
            }

            const targetId = message.to;
            const targetSocket = connections.get(targetId);

            if (!targetSocket) {
                return send(ws, {
                    type: "call_error",
                    error: "Usuário está offline"
                });
            }

            send(targetSocket, {
                ...message,
                from: ws.userId
            });

            console.log(
                `[CALL] ${message.type}: ${ws.userId} -> ${targetId}`
            );

            return;
        }

        send(ws, {
            type: "error",
            error: `Tipo de mensagem desconhecido: ${message.type}`
        });
    });

    /*
     * --------------------------------------------------------
     * DESCONECTOU
     * --------------------------------------------------------
     */

    ws.on("close", () => {
        if (ws.userId) {
            const user = users.get(ws.userId);

            if (user) {
                user.online = false;
            }

            connections.delete(ws.userId);

            broadcast({
                type: "presence",
                userId: ws.userId,
                online: false
            });

            console.log(`[OFFLINE] ${ws.userId}`);
        }

        console.log(`[WS] Conexão encerrada: ${connectionId}`);
    });

    ws.on("error", (error) => {
        console.log(`[WS ERROR] ${error.message}`);
    });
});

/*
 * ------------------------------------------------------------
 * SERVIDOR
 * ------------------------------------------------------------
 */

server.listen(PORT, "0.0.0.0", () => {
    console.log("");
    console.log("======================================");
    console.log("          VEXO MESSENGER");
    console.log("======================================");
    console.log(`Servidor HTTP: http://localhost:${PORT}`);
    console.log(`WebSocket:     ws://localhost:${PORT}`);
    console.log("--------------------------------------");
    console.log("Status: ONLINE");
    console.log("======================================");
    console.log("");
});
