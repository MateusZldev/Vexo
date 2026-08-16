const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3000;

const DATA_DIR = path.join(__dirname, '../data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const REQUESTS_FILE = path.join(DATA_DIR, 'requests.json');
const CONTACTS_FILE = path.join(DATA_DIR, 'contacts.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

function ensureFile(file) {
    if (!fs.existsSync(file)) {
        fs.writeFileSync(file, '[]');
    }
}

ensureFile(USERS_FILE);
ensureFile(REQUESTS_FILE);
ensureFile(CONTACTS_FILE);
ensureFile(MESSAGES_FILE);

function load(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return [];
    }
}

function save(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

let users = load(USERS_FILE);
let requests = load(REQUESTS_FILE);
let contacts = load(CONTACTS_FILE);
let messages = load(MESSAGES_FILE);

// Conexões WebSocket ativas
const connections = new Map();

function sendJSON(res, statusCode, data) {
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8'
    });

    res.end(JSON.stringify(data));
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let body = '';

        req.on('data', chunk => {
            body += chunk;
        });

        req.on('end', () => {
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch {
                reject(new Error('JSON inválido'));
            }
        });

        req.on('error', reject);
    });
}

function normalizeVexoId(value) {
    if (typeof value !== 'string') return null;

    const id = value.trim().replace(/^@/, '');

    if (!/^\d{3}$/.test(id)) {
        return null;
    }

    return id;
}

function findUser(id) {
    return users.find(user => user.id === id);
}

// Envia evento somente para o usuário conectado
function sendEvent(userId, event) {
    const ws = connections.get(userId);

    if (!ws || ws.readyState !== WebSocket.OPEN) {
        return false;
    }

    ws.send(JSON.stringify(event));
    return true;
}

const server = http.createServer(async (req, res) => {

    // STATUS
    if (req.method === 'GET' && req.url === '/') {
        return sendJSON(res, 200, {
            app: 'Vexo',
            status: 'online',
            users: users.length,
            websocket: true
        });
    }

    // CRIAR USUÁRIO
    if (req.method === 'POST' && req.url === '/users') {
        try {
            const body = await readBody(req);

            if (
                typeof body.name !== 'string' ||
                body.name.trim().length < 2
            ) {
                return sendJSON(res, 400, {
                    error: 'Nome inválido'
                });
            }

            const id = normalizeVexoId(body.username);

            if (!id) {
                return sendJSON(res, 400, {
                    error: 'O Vexo ID precisa ter exatamente 3 números'
                });
            }

            if (findUser(id)) {
                return sendJSON(res, 409, {
                    error: `@${id} já está em uso`
                });
            }

            const user = {
                id,
                username: `@${id}`,
                name: body.name.trim()
            };

            users.push(user);
            save(USERS_FILE, users);

            return sendJSON(res, 201, user);

        } catch {
            return sendJSON(res, 400, {
                error: 'JSON inválido'
            });
        }
    }

    // BUSCAR USUÁRIO
    if (req.method === 'GET' && req.url.startsWith('/users/')) {
        const id = normalizeVexoId(
            decodeURIComponent(req.url.substring('/users/'.length))
        );

        if (!id) {
            return sendJSON(res, 400, {
                error: 'Vexo ID inválido'
            });
        }

        const user = findUser(id);

        if (!user) {
            return sendJSON(res, 404, {
                error: 'Usuário não encontrado'
            });
        }

        return sendJSON(res, 200, user);
    }

    // ENVIAR SOLICITAÇÃO
    if (req.method === 'POST' && req.url === '/requests') {
        try {
            const body = await readBody(req);

            const from = normalizeVexoId(body.from);
            const to = normalizeVexoId(body.to);

            if (!from || !to) {
                return sendJSON(res, 400, {
                    error: 'IDs inválidos'
                });
            }

            if (from === to) {
                return sendJSON(res, 400, {
                    error: 'Você não pode adicionar a si mesmo'
                });
            }

            const sender = findUser(from);
            const receiver = findUser(to);

            if (!sender || !receiver) {
                return sendJSON(res, 404, {
                    error: 'Usuário não encontrado'
                });
            }

            const alreadyContact = contacts.some(contact =>
                (contact.user1 === from && contact.user2 === to) ||
                (contact.user1 === to && contact.user2 === from)
            );

            if (alreadyContact) {
                return sendJSON(res, 409, {
                    error: 'Vocês já são contatos'
                });
            }

            const alreadyRequest = requests.some(request =>
                request.from === from &&
                request.to === to &&
                request.status === 'pending'
            );

            if (alreadyRequest) {
                return sendJSON(res, 409, {
                    error: 'Solicitação já enviada'
                });
            }

            const request = {
                id: Date.now().toString(),
                from,
                to,
                status: 'pending',
                createdAt: new Date().toISOString()
            };

            requests.push(request);
            save(REQUESTS_FILE, requests);

            // ⚡ Envia instantaneamente para o destinatário
            sendEvent(to, {
                type: 'friend_request',
                request: {
                    id: request.id,
                    from: sender
                }
            });

            return sendJSON(res, 201, {
                message: 'Solicitação enviada',
                request
            });

        } catch {
            return sendJSON(res, 400, {
                error: 'JSON inválido'
            });
        }
    }

    // SOLICITAÇÕES RECEBIDAS
    if (req.method === 'GET' && req.url.startsWith('/requests/')) {
        const id = normalizeVexoId(
            decodeURIComponent(req.url.substring('/requests/'.length))
        );

        if (!id) {
            return sendJSON(res, 400, {
                error: 'ID inválido'
            });
        }

        const received = requests
            .filter(request =>
                request.to === id &&
                request.status === 'pending'
            )
            .map(request => ({
                ...request,
                fromUser: findUser(request.from)
            }));

        return sendJSON(res, 200, received);
    }

    // ACEITAR SOLICITAÇÃO
    if (
        req.method === 'POST' &&
        req.url.startsWith('/requests/') &&
        req.url.endsWith('/accept')
    ) {
        const parts = req.url.split('/');
        const requestId = parts[2];

        const request = requests.find(
            item => item.id === requestId
        );

        if (!request) {
            return sendJSON(res, 404, {
                error: 'Solicitação não encontrada'
            });
        }

        if (request.status !== 'pending') {
            return sendJSON(res, 400, {
                error: 'Solicitação já foi processada'
            });
        }

        request.status = 'accepted';

        contacts.push({
            user1: request.from,
            user2: request.to,
            createdAt: new Date().toISOString()
        });

        save(REQUESTS_FILE, requests);
        save(CONTACTS_FILE, contacts);

        // ⚡ Avisar os dois usuários
        sendEvent(request.from, {
            type: 'friend_request_accepted',
            user: findUser(request.to)
        });

        sendEvent(request.to, {
            type: 'friend_request_accepted',
            user: findUser(request.from)
        });

        return sendJSON(res, 200, {
            message: 'Solicitação aceita',
            contact: {
                user1: request.from,
                user2: request.to
            }
        });
    }

    // RECUSAR SOLICITAÇÃO
    if (
        req.method === 'POST' &&
        req.url.startsWith('/requests/') &&
        req.url.endsWith('/reject')
    ) {
        const parts = req.url.split('/');
        const requestId = parts[2];

        const request = requests.find(
            item => item.id === requestId
        );

        if (!request) {
            return sendJSON(res, 404, {
                error: 'Solicitação não encontrada'
            });
        }

        if (request.status !== 'pending') {
            return sendJSON(res, 400, {
                error: 'Solicitação já foi processada'
            });
        }

        request.status = 'rejected';

        save(REQUESTS_FILE, requests);

        sendEvent(request.from, {
            type: 'friend_request_rejected',
            user: findUser(request.to)
        });

        return sendJSON(res, 200, {
            message: 'Solicitação recusada'
        });
    }

    // ENVIAR MENSAGEM
    if (req.method === 'POST' && req.url === '/messages') {
        try {
            const body = await readBody(req);

            const from = normalizeVexoId(body.from);
            const to = normalizeVexoId(body.to);
            const text = typeof body.text === 'string'
                ? body.text.trim()
                : '';

            if (!from || !to) {
                return sendJSON(res, 400, {
                    error: 'IDs inválidos'
                });
            }

            if (!text) {
                return sendJSON(res, 400, {
                    error: 'Mensagem vazia'
                });
            }

            if (text.length > 2000) {
                return sendJSON(res, 400, {
                    error: 'Mensagem muito grande'
                });
            }

            if (!findUser(from) || !findUser(to)) {
                return sendJSON(res, 404, {
                    error: 'Usuário não encontrado'
                });
            }

            const areContacts = contacts.some(contact =>
                (contact.user1 === from && contact.user2 === to) ||
                (contact.user1 === to && contact.user2 === from)
            );

            if (!areContacts) {
                return sendJSON(res, 403, {
                    error: 'Vocês ainda não são contatos'
                });
            }

            const message = {
                id: Date.now().toString(),
                from,
                to,
                text,
                createdAt: new Date().toISOString()
            };

            messages.push(message);
            save(MESSAGES_FILE, messages);

            // ⚡ Entrega instantânea ao destinatário
            sendEvent(to, {
                type: 'message',
                message
            });

            return sendJSON(res, 201, {
                message
            });

        } catch {
            return sendJSON(res, 400, {
                error: 'JSON inválido'
            });
        }
    }

    // HISTÓRICO DE CONVERSA
    if (
        req.method === 'GET' &&
        req.url.startsWith('/messages/')
    ) {
        const parsedUrl = new URL(
            req.url,
            `http://${req.headers.host}`
        );

        const parts = parsedUrl.pathname.split('/');

        const user1 = normalizeVexoId(parts[2]);
        const user2 = normalizeVexoId(parts[3]);

        if (!user1 || !user2) {
            return sendJSON(res, 400, {
                error: 'IDs inválidos'
            });
        }

        const areContacts = contacts.some(contact =>
            (contact.user1 === user1 && contact.user2 === user2) ||
            (contact.user1 === user2 && contact.user2 === user1)
        );

        if (!areContacts) {
            return sendJSON(res, 403, {
                error: 'Vocês ainda não são contatos'
            });
        }

        let limit = Number(
            parsedUrl.searchParams.get('limit') || 30
        );

        // Limite seguro para celulares fracos
        if (!Number.isFinite(limit)) {
            limit = 30;
        }

        limit = Math.max(1, Math.min(50, Math.floor(limit)));

        const conversation = messages
            .filter(message =>
                (message.from === user1 && message.to === user2) ||
                (message.from === user2 && message.to === user1)
            )
            .slice(-limit);

        return sendJSON(res, 200, {
            messages: conversation,
            count: conversation.length,
            limit
        });
    }

    // CONTATOS
    if (
        req.method === 'GET' &&
        req.url.startsWith('/contacts/')
    ) {
        const id = normalizeVexoId(
            decodeURIComponent(req.url.substring('/contacts/'.length))
        );

        if (!id) {
            return sendJSON(res, 400, {
                error: 'ID inválido'
            });
        }

        const userContacts = contacts
            .filter(contact =>
                contact.user1 === id ||
                contact.user2 === id
            )
            .map(contact => {
                const otherId =
                    contact.user1 === id
                        ? contact.user2
                        : contact.user1;

                return findUser(otherId);
            })
            .filter(Boolean);

        return sendJSON(res, 200, userContacts);
    }

    sendJSON(res, 404, {
        error: 'Rota não encontrada'
    });
});

// WebSocket
const wss = new WebSocket.Server({ server });

wss.on('connection', (ws, req) => {

    const url = new URL(
        req.url,
        `http://${req.headers.host}`
    );

    const id = normalizeVexoId(
        url.searchParams.get('id')
    );

    if (!id || !findUser(id)) {
        ws.close(1008, 'ID inválido');
        return;
    }

    // Uma conexão por usuário
    const oldConnection = connections.get(id);

    if (oldConnection && oldConnection !== ws) {
        oldConnection.close(1000, 'Nova conexão');
    }

    connections.set(id, ws);

    console.log(`WebSocket conectado: @${id}`);

    ws.send(JSON.stringify({
        type: 'connected',
        user: findUser(id)
    }));

    ws.on('close', () => {
        if (connections.get(id) === ws) {
            connections.delete(id);
        }

        console.log(`WebSocket desconectado: @${id}`);
    });

    ws.on('error', () => {
        if (connections.get(id) === ws) {
            connections.delete(id);
        }
    });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`Vexo Server rodando na porta ${PORT}`);
    console.log(`Usuários carregados: ${users.length}`);
    console.log(`Solicitações carregadas: ${requests.length}`);
    console.log(`Contatos carregados: ${contacts.length}`);
    console.log(`Mensagens carregadas: ${messages.length}`);
    console.log(`WebSocket: ativo`);
});
