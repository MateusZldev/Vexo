const express = require("express");
const http = require("http");
const cors = require("cors");
const { WebSocketServer } = require("ws");
const { randomUUID } = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, "../data");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const MESSAGES_FILE = path.join(DATA_DIR, "messages.json");

app.use(cors());
app.use(express.json());

/*
 * ============================================================
 * VEXO MESSENGER SERVER
 * Version 0.2.0
 * ============================================================
 *
 * Recursos:
 *
 * - Usuários persistentes
 * - IDs @xxx
 * - WebSocket
 * - Mensagens em tempo real
 * - Mensagens offline
 * - Histórico
 * - Presença online/offline
 * - Sinalização preparada para chamadas
 *
 * Criptografia E2E será adicionada posteriormente.
 * ============================================================
 */


/*
 * ------------------------------------------------------------
 * PREPARAÇÃO DOS ARQUIVOS
 * ------------------------------------------------------------
 */

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, {
        recursive: true
    });
}

function ensureFile(file, defaultValue) {
    if (!fs.existsSync(file)) {
        fs.writeFileSync(
            file,
            JSON.stringify(defaultValue, null, 2),
            "utf8"
        );
    }
}

ensureFile(USERS_FILE, []);
ensureFile(MESSAGES_FILE, []);


/*
 * ------------------------------------------------------------
 * CARREGAMENTO
 * ------------------------------------------------------------
 */

function loadJSON(file, fallback) {
    try {
        const content = fs.readFileSync(file, "utf8");

        if (!content.trim()) {
            return fallback;
        }

        return JSON.parse(content);
    } catch (error) {
        console.log(
            `[DATA] Erro ao carregar ${path.basename(file)}: ${error.message}`
        );

        return fallback;
    }
}

let users = loadJSON(USERS_FILE, []);
let messages = loadJSON(MESSAGES_FILE, []);


/*
 * ------------------------------------------------------------
 * SALVAMENTO
 * ------------------------------------------------------------
 */

function saveUsers() {
    fs.writeFileSync(
        USERS_FILE,
        JSON.stringify(users, null, 2),
        "utf8"
    );
}

function saveMessages() {
    fs.writeFileSync(
        MESSAGES_FILE,
        JSON.stringify(messages, null, 2),
        "utf8"
    );
}


/*
 * ------------------------------------------------------------
 * MAPAS EM MEMÓRIA
 * ------------------------------------------------------------
 */

const connections = new Map();


/*
 * ------------------------------------------------------------
 * ID DE USUÁRIO
 * ------------------------------------------------------------
 */

function generateUserId() {
    let highest = 99;

    for (const user of users) {
        if (!user.id) {
            continue;
        }

        const number = Number(
            String(user.id).replace("@", "")
        );

        if (
            Number.isInteger(number) &&
            number > highest
        ) {
            highest = number;
        }
    }

    return `@${highest + 1}`;
}


/*
 * ------------------------------------------------------------
 * BUSCAR USUÁRIO
 * ------------------------------------------------------------
 */

function findUser(userId) {
    return users.find(
        user => user.id === userId
    );
}


/*
 * ------------------------------------------------------------
 * BUSCAR MENSAGEM
 * ------------------------------------------------------------
 */

function findMessage(messageId) {
    return messages.find(
        message => message.id === messageId
    );
}


/*
 * ------------------------------------------------------------
 * ENVIO WEBSOCKET
 * ------------------------------------------------------------
 */

function send(ws, data) {
    if (
        ws &&
        ws.readyState === ws.OPEN
    ) {
        ws.send(
            JSON.stringify(data)
        );

        return true;
    }

    return false;
}


/*
 * ------------------------------------------------------------
 * BROADCAST
 * ------------------------------------------------------------
 */

function broadcast(data, except = null) {
    for (const ws of connections.values()) {
        if (
            ws !== except &&
            ws.readyState === ws.OPEN
        ) {
            send(ws, data);
        }
    }
}


/*
 * ------------------------------------------------------------
 * STATUS
 * ------------------------------------------------------------
 */

app.get("/", (req, res) => {
    res.json({
        app: "Vexo",
        status: "online",
        version: "0.2.0",
        server: "Vexo Messenger Server"
    });
});


app.get("/api/status", (req, res) => {
    res.json({
        status: "online",
        version: "0.2.0",
        users: users.length,
        online: connections.size,
        messages: messages.length,
        uptime: process.uptime()
    });
});


/*
 * ------------------------------------------------------------
 * CRIAR USUÁRIO
 * ------------------------------------------------------------
 */

app.post("/api/users", (req, res) => {
    const name =
        typeof req.body?.name === "string"
            ? req.body.name.trim()
            : "";

    if (!name) {
        return res.status(400).json({
            error: "Nome obrigatório"
        });
    }

    const user = {
        id: generateUserId(),
        name,
        createdAt: new Date().toISOString(),
        online: false
    };

    users.push(user);

    saveUsers();

    console.log(
        `[USUÁRIO] Criado ${user.id} - ${user.name}`
    );

    res.status(201).json(user);
});


/*
 * ------------------------------------------------------------
 * LISTAR USUÁRIOS
 * ------------------------------------------------------------
 */

app.get("/api/users", (req, res) => {
    res.json(users);
});


/*
 * ------------------------------------------------------------
 * BUSCAR USUÁRIO
 * ------------------------------------------------------------
 */

app.get("/api/users/:id", (req, res) => {
    const user = findUser(req.params.id);

    if (!user) {
        return res.status(404).json({
            error: "Usuário não encontrado"
        });
    }

    res.json(user);
});


/*
 * ------------------------------------------------------------
 * HISTÓRICO ENTRE DOIS USUÁRIOS
 * ------------------------------------------------------------
 */

app.get("/api/messages", (req, res) => {
    const { user1, user2 } = req.query;

    if (!user1 || !user2) {
        return res.status(400).json({
            error: "Informe user1 e user2"
        });
    }

    const conversation = messages.filter(
        message =>
            (
                message.from === user1 &&
                message.to === user2
            ) ||
            (
                message.from === user2 &&
                message.to === user1
            )
    );

    res.json(conversation);
});


/*
 * ------------------------------------------------------------
 * WEBSOCKET
 * ------------------------------------------------------------
 */

const wss = new WebSocketServer({
    server
});


wss.on("connection", (ws) => {

    const connectionId = randomUUID();

    ws.connectionId = connectionId;
    ws.userId = null;

    console.log(
        `[WS] Nova conexão: ${connectionId}`
    );

    send(ws, {
        type: "connected",
        connectionId
    });


    /*
     * --------------------------------------------------------
     * RECEBER MENSAGENS
     * --------------------------------------------------------
     */

    ws.on("message", (raw) => {

        let message;

        try {
            message = JSON.parse(
                raw.toString()
            );
        } catch {
            send(ws, {
                type: "error",
                error: "JSON inválido"
            });

            return;
        }


        /*
         * ----------------------------------------------------
         * LOGIN
         * ----------------------------------------------------
         */

        if (message.type === "login") {

            const userId = message.userId;

            const user = findUser(userId);

            if (!user) {
                send(ws, {
                    type: "error",
                    error: "Usuário não encontrado"
                });

                return;
            }

            /*
             * Se já existir uma conexão para o usuário,
             * fechamos a antiga.
             */

            const oldConnection =
                connections.get(userId);

            if (
                oldConnection &&
                oldConnection !== ws
            ) {
                try {
                    oldConnection.close();
                } catch {}
            }

            ws.userId = userId;

            connections.set(
                userId,
                ws
            );

            user.online = true;

            saveUsers();

            send(ws, {
                type: "login_success",
                user
            });

            /*
             * Avisar outros usuários.
             */

            broadcast({
                type: "presence",
                userId,
                online: true
            }, ws);

            /*
             * Entregar mensagens pendentes.
             */

            const pendingMessages =
                messages.filter(
                    message =>
                        message.to === userId &&
                        message.delivered === false
                );

            for (
                const pending of pendingMessages
            ) {

                send(ws, {
                    type: "message",
                    ...pending
                });

                pending.delivered = true;
                pending.deliveredAt =
                    new Date().toISOString();
            }

            if (pendingMessages.length > 0) {
                saveMessages();

                console.log(
                    `[OFFLINE] ${pendingMessages.length} mensagem(ns) entregue(s) para ${userId}`
                );
            }

            console.log(
                `[ONLINE] ${userId} - ${user.name}`
            );

            return;
        }


        /*
         * ----------------------------------------------------
         * MENSAGEM
         * ----------------------------------------------------
         */

        if (message.type === "message") {

            if (!ws.userId) {
                send(ws, {
                    type: "error",
                    error: "Você precisa fazer login"
                });

                return;
            }

            const sender =
                findUser(ws.userId);

            const targetId =
                message.to;

            const targetUser =
                findUser(targetId);

            if (!targetUser) {
                send(ws, {
                    type: "error",
                    error: "Destinatário não encontrado"
                });

                return;
            }

            const text =
                typeof message.text === "string"
                    ? message.text
                    : "";

            if (!text.trim()) {
                send(ws, {
                    type: "error",
                    error: "Mensagem vazia"
                });

                return;
            }

            const messageData = {
                id: randomUUID(),

                type: "message",

                from: ws.userId,

                fromName: sender.name,

                to: targetId,

                text,

                timestamp:
                    new Date().toISOString(),

                delivered: false,

                read: false
            };

            /*
             * SALVA PRIMEIRO.
             *
             * Assim, mesmo que o destinatário esteja
             * offline, a mensagem continua existindo.
             */

            messages.push(messageData);

            saveMessages();


            /*
             * Destinatário está online?
             */

            const targetSocket =
                connections.get(targetId);

            if (
                targetSocket &&
                targetSocket.readyState === targetSocket.OPEN
            ) {

                send(
                    targetSocket,
                    messageData
                );

                messageData.delivered = true;
                messageData.deliveredAt =
                    new Date().toISOString();

                saveMessages();

                send(ws, {
                    type: "message_sent",
                    message: messageData
                });

                console.log(
                    `[MSG] ${ws.userId} -> ${targetId}: ${text}`
                );

            } else {

                send(ws, {
                    type: "message_pending",
                    message: messageData
                });

                console.log(
                    `[MSG OFFLINE] ${ws.userId} -> ${targetId}: ${text}`
                );
            }

            return;
        }


        /*
         * ----------------------------------------------------
         * MARCAR COMO LIDA
         * ----------------------------------------------------
         */

        if (message.type === "message_read") {

            if (!ws.userId) {
                return;
            }

            const targetMessage =
                findMessage(message.messageId);

            if (!targetMessage) {
                return;
            }

            /*
             * Somente o destinatário pode marcar
             * a mensagem como lida.
             */

            if (
                targetMessage.to !== ws.userId
            ) {
                return;
            }

            targetMessage.read = true;

            targetMessage.readAt =
                new Date().toISOString();

            saveMessages();

            const senderSocket =
                connections.get(
                    targetMessage.from
                );

            if (senderSocket) {
                send(senderSocket, {
                    type: "message_read",
                    messageId:
                        targetMessage.id,
                    by: ws.userId
                });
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
         * SINALIZAÇÃO DE CHAMADAS
         * ----------------------------------------------------
         *
         * Aqui ainda não existe áudio/vídeo.
         *
         * Essa camada será usada posteriormente pelo
         * WebRTC para trocar:
         *
         * - offer
         * - answer
         * - ICE candidates
         *
         * ----------------------------------------------------
         */

        if (
            message.type === "call_offer" ||
            message.type === "call_answer" ||
            message.type === "call_ice" ||
            message.type === "call_end"
        ) {

            if (!ws.userId) {
                send(ws, {
                    type: "error",
                    error: "Você precisa fazer login"
                });

                return;
            }

            const targetId =
                message.to;

            const targetSocket =
                connections.get(targetId);

            if (
                !targetSocket ||
                targetSocket.readyState !== targetSocket.OPEN
            ) {
                send(ws, {
                    type: "call_error",
                    error: "Usuário está offline"
                });

                return;
            }

            send(
                targetSocket,
                {
                    ...message,
                    from: ws.userId
                }
            );

            console.log(
                `[CALL] ${message.type}: ${ws.userId} -> ${targetId}`
            );

            return;
        }


        /*
         * ----------------------------------------------------
         * TIPO DESCONHECIDO
         * ----------------------------------------------------
         */

        send(ws, {
            type: "error",
            error:
                `Tipo desconhecido: ${message.type}`
        });

    });


    /*
     * --------------------------------------------------------
     * DESCONECTOU
     * --------------------------------------------------------
     */

    ws.on("close", () => {

        if (ws.userId) {

            const user =
                findUser(ws.userId);

            /*
             * Só marca offline se essa ainda for
             * a conexão atual do usuário.
             */

            if (
                connections.get(ws.userId) === ws
            ) {

                connections.delete(
                    ws.userId
                );

                if (user) {
                    user.online = false;
                }

                saveUsers();

                broadcast({
                    type: "presence",
                    userId: ws.userId,
                    online: false
                });

                console.log(
                    `[OFFLINE] ${ws.userId}`
                );
            }
        }

        console.log(
            `[WS] Conexão encerrada: ${connectionId}`
        );
    });


    ws.on("error", (error) => {
        console.log(
            `[WS ERROR] ${error.message}`
        );
    });

});


/*
 * ------------------------------------------------------------
 * INICIAR SERVIDOR
 * ------------------------------------------------------------
 */

server.listen(
    PORT,
    "0.0.0.0",
    () => {

        console.log("");
        console.log(
            "=========================================="
        );
        console.log(
            "          VEXO MESSENGER SERVER"
        );
        console.log(
            "=========================================="
        );
        console.log(
            `Versão:        0.2.0`
        );
        console.log(
            `HTTP:          http://localhost:${PORT}`
        );
        console.log(
            `WebSocket:     ws://localhost:${PORT}`
        );
        console.log(
            `Usuários:      ${users.length}`
        );
        console.log(
            `Mensagens:     ${messages.length}`
        );
        console.log(
            "Status:        ONLINE"
        );
        console.log(
            "=========================================="
        );
        console.log("");
    }
);
