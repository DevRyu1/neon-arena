const express = require('express');
const http = require('http');
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));

// --- CONFIG ---
const CONFIG = {
    friction: 0.96,
    speed: 8,
    radius: 20,
    arenaStart: 350
};

// --- STATE ---
const rooms = {}; 
const socketRoomMap = {}; 

function generateCode() {
    return Math.random().toString(36).substring(2, 6).toUpperCase();
}

io.on('connection', (socket) => {
    
    socket.on('createRoom', () => {
        const code = generateCode();
        rooms[code] = {
            players: {},
            active: false,
            arenaRadius: CONFIG.arenaStart,
            explosions: []
        };
        joinRoom(socket, code);
    });

    socket.on('joinRoom', (code) => {
        code = code.toUpperCase();
        if (rooms[code]) {
            joinRoom(socket, code);
        } else {
            socket.emit('errorMsg', "Room not found!");
        }
    });

    socket.on('input', (isDashing) => {
        const code = socketRoomMap[socket.id];
        if (code && rooms[code] && rooms[code].players[socket.id]) {
            rooms[code].players[socket.id].input = isDashing;
        }
    });

    socket.on('startGame', () => {
        const code = socketRoomMap[socket.id];
        if (code && rooms[code]) {
            startMatch(code);
        }
    });

    // --- NEW: REMATCH VOTE ---
    socket.on('voteRematch', () => {
        const code = socketRoomMap[socket.id];
        if (code && rooms[code]) {
            const player = rooms[code].players[socket.id];
            player.rematch = true;
            checkRematchStatus(code);
        }
    });

    socket.on('disconnect', () => {
        const code = socketRoomMap[socket.id];
        if (code && rooms[code]) {
            delete rooms[code].players[socket.id];
            
            if (Object.keys(rooms[code].players).length === 0) {
                delete rooms[code];
            } else {
                io.to(code).emit('updateLobby', rooms[code].players);
                // If someone leaves during voting, recalculate votes
                if (!rooms[code].active) checkRematchStatus(code);
            }
        }
    });
});

function joinRoom(socket, code) {
    const oldCode = socketRoomMap[socket.id];
    if(oldCode) socket.leave(oldCode);

    socket.join(code);
    socketRoomMap[socket.id] = code;

    rooms[code].players[socket.id] = {
        id: socket.id,
        x: 0, y: 0, vx: 0, vy: 0, angle: 0,
        color: ['#00f3ff', '#ff0055', '#00ff66', '#ffcc00', '#aa00ff'][Object.keys(rooms[code].players).length % 5],
        alive: true,
        input: false,
        rematch: false // Track if they voted
    };

    socket.emit('roomJoined', { code, id: socket.id });
    io.to(code).emit('updateLobby', rooms[code].players);
}

function checkRematchStatus(code) {
    const room = rooms[code];
    const pIds = Object.keys(room.players);
    const total = pIds.length;
    
    // Count how many have voted true
    const votes = pIds.filter(id => room.players[id].rematch).length;

    // Send update to clients (e.g. "2 / 4")
    io.to(code).emit('rematchUpdate', { votes, total });

    // If everyone voted, start!
    if (votes === total && total > 1) {
        startMatch(code);
    }
}

function startMatch(code) {
    const room = rooms[code];
    room.active = true;
    resetPositions(room);
    
    // Reset vote flags
    Object.values(room.players).forEach(p => p.rematch = false);
    
    io.to(code).emit('gameStarted');
}

// --- PHYSICS LOOP ---
setInterval(() => {
    for (const code in rooms) {
        const room = rooms[code];
        if (!room.active) continue;

        if (room.arenaRadius > 100) room.arenaRadius -= 0.15;

        const pIds = Object.keys(room.players);
        let aliveCount = 0;
        let lastAliveId = null;

        pIds.forEach(id => {
            const p = room.players[id];
            if (!p.alive) return;

            aliveCount++;
            lastAliveId = id;

            if (p.input) {
                p.vx += Math.cos(p.angle) * 0.5;
                p.vy += Math.sin(p.angle) * 0.5;
            } else {
                p.angle += 0.1;
            }

            p.x += p.vx;
            p.y += p.vy;
            p.vx *= CONFIG.friction;
            p.vy *= CONFIG.friction;

            const s = Math.hypot(p.vx, p.vy);
            if (s > CONFIG.speed) { p.vx = (p.vx/s)*CONFIG.speed; p.vy = (p.vy/s)*CONFIG.speed; }

            if (Math.hypot(p.x, p.y) > room.arenaRadius + CONFIG.radius) {
                p.alive = false;
                io.to(code).emit('explosion', {x:p.x, y:p.y, color:p.color});
            }
        });

        for (let i=0; i<pIds.length; i++) {
            for (let j=i+1; j<pIds.length; j++) {
                const p1 = room.players[pIds[i]];
                const p2 = room.players[pIds[j]];
                if (!p1.alive || !p2.alive) continue;

                const dx = p2.x - p1.x, dy = p2.y - p1.y;
                const dist = Math.hypot(dx, dy);

                if (dist < CONFIG.radius * 2) {
                    const angle = Math.atan2(dy, dx);
                    const force = 12;
                    p1.vx -= Math.cos(angle)*force; p1.vy -= Math.sin(angle)*force;
                    p2.vx += Math.cos(angle)*force; p2.vy += Math.sin(angle)*force;
                    io.to(code).emit('collision', {x:(p1.x+p2.x)/2, y:(p1.y+p2.y)/2});
                }
            }
        }

        if (aliveCount <= 1 && pIds.length > 1) {
            room.active = false;
            io.to(code).emit('gameOver', lastAliveId);
        }

        io.to(code).emit('tick', { players: room.players, r: room.arenaRadius });
    }
}, 1000/60);

function resetPositions(room) {
    room.arenaRadius = CONFIG.arenaStart;
    const ids = Object.keys(room.players);
    ids.forEach((id, i) => {
        const ang = (i / ids.length) * 6.28;
        const p = room.players[id];
        p.alive = true;
        p.x = Math.cos(ang)*150;
        p.y = Math.sin(ang)*150;
        p.angle = ang + Math.PI;
        p.vx = 0; p.vy = 0;
    });
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});