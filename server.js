const express = require('express');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http);

app.use(express.static('public'));

const games = {};
const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const RANK_VALUES = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14 };

function createDeck() {
    const deck = [];
    for (const suit of SUITS) for (const rank of RANKS) deck.push({ suit, rank, value: RANK_VALUES[rank] });
    for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    return deck;
}

function checkStraight(values) {
    const unique = [...new Set(values)];
    const sorted = unique.sort((a, b) => b - a);
    if (sorted.length < 5) return null;
    for (let i = 0; i <= sorted.length - 5; i++) {
        if (sorted[i] - sorted[i + 4] === 4) return { high: sorted[i] };
    }
    if (sorted[0] === 14 && sorted[1] === 5 && sorted[2] === 4 && sorted[3] === 3 && sorted[4] === 2) return { high: 5 };
    return null;
}

function evaluateHand(cards) {
    const values = cards.map(c => c.value).sort((a, b) => b - a);
    const suits = cards.map(c => c.suit);
    const isFlush = new Set(suits).size === 1;
    const straight = checkStraight(values);
    
    const counts = {};
    values.forEach(v => counts[v] = (counts[v] || 0) + 1);
    const entries = Object.entries(counts).map(([v, c]) => ({ value: parseInt(v), count: c }));
    entries.sort((a, b) => b.count - a.count || b.value - a.value);
    
    if (isFlush && straight && straight.high === 14) return { name: 'Роял-флеш', rank: 9, compare: [14] };
    if (isFlush && straight) return { name: 'Стрит-флеш', rank: 8, compare: [straight.high] };
    if (entries[0].count === 4) {
        const kicker = values.find(v => v !== entries[0].value);
        return { name: 'Каре', rank: 7, compare: [entries[0].value, kicker] };
    }
    if (entries[0].count === 3 && entries[1] && entries[1].count >= 2) {
        return { name: 'Фулл-хаус', rank: 6, compare: [entries[0].value, entries[1].value] };
    }
    if (isFlush) return { name: 'Флеш', rank: 5, compare: values };
    if (straight) return { name: 'Стрит', rank: 4, compare: [straight.high] };
    if (entries[0].count === 3) {
        const kickers = values.filter(v => v !== entries[0].value).sort((a, b) => b - a);
        return { name: 'Тройка', rank: 3, compare: [entries[0].value, ...kickers] };
    }
    if (entries[0].count === 2 && entries[1] && entries[1].count === 2) {
        const highPair = Math.max(entries[0].value, entries[1].value);
        const lowPair = Math.min(entries[0].value, entries[1].value);
        const kicker = values.find(v => v !== highPair && v !== lowPair);
        return { name: 'Две пары', rank: 2, compare: [highPair, lowPair, kicker] };
    }
    if (entries[0].count === 2) {
        const kickers = values.filter(v => v !== entries[0].value).sort((a, b) => b - a);
        return { name: 'Пара', rank: 1, compare: [entries[0].value, ...kickers] };
    }
    return { name: 'Старшая карта', rank: 0, compare: values };
}

function compareHands(hand1, hand2) {
    if (hand1.rank !== hand2.rank) return hand1.rank - hand2.rank;
    for (let i = 0; i < Math.min(hand1.compare.length, hand2.compare.length); i++) {
        if (hand1.compare[i] !== hand2.compare[i]) return hand1.compare[i] - hand2.compare[i];
    }
    return 0;
}

function getBestHand(playerCards, communityCards) {
    const allCards = [...playerCards, ...communityCards];
    if (allCards.length < 5) return evaluateHand(allCards);
    let best = null;
    for (let i = 0; i < allCards.length; i++) {
        for (let j = i + 1; j < allCards.length; j++) {
            for (let k = j + 1; k < allCards.length; k++) {
                for (let l = k + 1; l < allCards.length; l++) {
                    for (let m = l + 1; m < allCards.length; m++) {
                        const hand = evaluateHand([allCards[i], allCards[j], allCards[k], allCards[l], allCards[m]]);
                        if (!best || compareHands(hand, best) > 0) best = hand;
                    }
                }
            }
        }
    }
    return best;
}

io.on('connection', (socket) => {
    console.log('✅ Подключился:', socket.id);

    socket.on('createGame', (data) => {
        const gameId = Math.random().toString(36).substring(2, 8).toUpperCase();
        games[gameId] = {
            id: gameId,
            players: [{ id: socket.id, name: data.playerName, chips: 1000, cards: [], bet: 0, folded: false, isHost: true, acted: false }],
            deck: [], communityCards: [], pot: 0, currentBet: 0, phase: 'waiting',
            currentPlayerIndex: 0, hostId: socket.id, actionInProgress: false, nextPlayerRunning: false
        };
        socket.join(gameId);
        socket.emit('gameCreated', { gameId, game: games[gameId] });
    });

    socket.on('joinGame', (data) => {
        const gameId = data.gameId.toUpperCase();
        const game = games[gameId];
        if (!game) { socket.emit('error', 'Игра не найдена!'); return; }
        if (game.players.length >= 6) { socket.emit('error', 'Игра заполнена!'); return; }
        if (game.phase !== 'waiting') { socket.emit('error', 'Игра уже началась!'); return; }
        if (!game.players.find(p => p.id === socket.id)) {
            game.players.push({ id: socket.id, name: data.playerName, chips: 1000, cards: [], bet: 0, folded: false, isHost: false, acted: false });
        }
        socket.join(gameId);
        socket.emit('joinedLobby', { gameId, game: game });
        io.to(gameId).emit('gameUpdate', game);
        io.to(gameId).emit('playerJoined', { name: data.playerName, total: game.players.length });
    });

    socket.on('startGame', (gameId) => {
        const game = games[gameId];
        if (!game || game.players.length < 2 || socket.id !== game.hostId) return;
        
        game.phase = 'preflop';
        game.deck = createDeck();
        game.communityCards = [];
        game.pot = 0;
        game.currentBet = 10;
        game.actionInProgress = false;
        game.nextPlayerRunning = false;
        
        game.players.forEach(p => { p.cards = [game.deck.pop(), game.deck.pop()]; p.bet = 0; p.folded = false; p.acted = false; });
        game.players[0].bet = 5; game.players[0].chips -= 5; game.players[0].acted = true;
        game.players[1].bet = 10; game.players[1].chips -= 10; game.players[1].acted = true;
        game.pot = 15;
        game.currentPlayerIndex = 2 % game.players.length;
        
        io.to(gameId).emit('gameStarted');
        setTimeout(() => {
            io.to(gameId).emit('gameUpdate', game);
            io.to(gameId).emit('phaseChanged', { phase: 'preflop', message: '🎴 Префлоп' });
            io.to(gameId).emit('playerTurn', { playerId: game.players[game.currentPlayerIndex].id, playerName: game.players[game.currentPlayerIndex].name });
        }, 1000);
    });

    socket.on('playerAction', (data) => {
        const game = games[data.gameId];
        if (!game || game.phase === 'waiting' || game.actionInProgress) return;
        
        const playerIndex = game.players.findIndex(p => p.id === socket.id);
        if (playerIndex === -1 || playerIndex !== game.currentPlayerIndex) { socket.emit('error', 'Не ваш ход!'); return; }
        
        const player = game.players[playerIndex];
        if (player.folded) return;

        if (data.action === 'call' && player.bet >= game.currentBet) {
            player.acted = true;
            nextPlayer(game, data.gameId);
            io.to(data.gameId).emit('gameUpdate', game);
            return;
        }
        
        game.actionInProgress = true;
        io.to(data.gameId).emit('lockActions');
        
        let actionSuccess = true;
        
        switch(data.action) {
            case 'fold':
                player.folded = true;
                player.acted = true;
                io.to(data.gameId).emit('playerFolded', { name: player.name });
                break;
            case 'call':
                const callAmt = Math.min(game.currentBet - player.bet, player.chips);
                if (callAmt <= 0) { actionSuccess = false; break; }
                player.chips -= callAmt;
                player.bet += callAmt;
                game.pot += callAmt;
                player.acted = true;
                io.to(data.gameId).emit('playerActionAnim', { name: player.name, action: 'call', amount: callAmt });
                break;
            case 'raise':
                const raiseAmt = Math.min(data.amount || game.currentBet, player.chips + player.bet);
                if (raiseAmt < game.currentBet) { actionSuccess = false; break; }
                const diff = raiseAmt - player.bet;
                player.chips -= diff;
                player.bet = raiseAmt;
                game.pot += diff;
                game.currentBet = raiseAmt;
                player.acted = true;
                game.players.forEach(p => { if (p.id !== player.id && !p.folded && p.chips > 0) p.acted = false; });
                io.to(data.gameId).emit('playerActionAnim', { name: player.name, action: 'raise', amount: raiseAmt });
                break;
            case 'allin':
                const amt = player.chips;
                if (amt <= 0) { actionSuccess = false; break; }
                game.pot += amt;
                player.bet += amt;
                player.chips = 0;
                player.acted = true;
                if (player.bet > game.currentBet) {
                    game.currentBet = player.bet;
                    game.players.forEach(p => { if (p.id !== player.id && !p.folded && p.chips > 0) p.acted = false; });
                }
                io.to(data.gameId).emit('playerActionAnim', { name: player.name, action: 'allin', amount: amt });
                break;
        }
        
        if (!actionSuccess) {
            player.acted = false;
            game.actionInProgress = false;
            io.to(data.gameId).emit('unlockActions');
            io.to(data.gameId).emit('playerTurn', { playerId: player.id, playerName: player.name });
            return;
        }
        
        setTimeout(() => {
            nextPlayer(game, data.gameId);
            io.to(data.gameId).emit('gameUpdate', game);
            game.actionInProgress = false;
            io.to(data.gameId).emit('unlockActions');
        }, 800);
    });

    function nextPlayer(game, gameId) {
        if (game.nextPlayerRunning) return;
        game.nextPlayerRunning = true;
        
        const active = game.players.filter(p => !p.folded);
        if (active.length <= 1) {
            game.nextPlayerRunning = false;
            setTimeout(() => endGame(game, gameId), 1500);
            return;
        }
        
        const allActed = active.every(p => p.acted === true);
        const allBetsEqual = active.every(p => p.bet === game.currentBet || p.chips === 0);
        
        if (allActed && allBetsEqual) {
            if (game.phase === 'river') {
                game.nextPlayerRunning = false;
                setTimeout(() => endGame(game, gameId), 2000);
                return;
            }
            
            game.actionInProgress = true;
            io.to(gameId).emit('lockActions');
            
            setTimeout(() => {
                let phase, msg;
                switch(game.phase) {
                    case 'preflop':
                        phase = 'flop'; msg = '🌟 Флоп';
                        const c1 = game.deck.pop(), c2 = game.deck.pop(), c3 = game.deck.pop();
                        game.communityCards.push(c1);
                        game.phase = phase;
                        game.currentBet = 0;
                        game.players.forEach(p => { p.bet = 0; p.acted = false; });
                        io.to(gameId).emit('phaseChanged', { phase, message: msg + ' 1/3' });
                        io.to(gameId).emit('gameUpdate', game);
                        setTimeout(() => { game.communityCards.push(c2); io.to(gameId).emit('gameUpdate', game); }, 600);
                        setTimeout(() => {
                            game.communityCards.push(c3);
                            game.actionInProgress = false;
                            io.to(gameId).emit('gameUpdate', game);
                            io.to(gameId).emit('unlockActions');
                            game.currentPlayerIndex = 0;
                            while (game.players[game.currentPlayerIndex].folded || game.players[game.currentPlayerIndex].chips === 0) {
                                game.currentPlayerIndex = (game.currentPlayerIndex + 1) % game.players.length;
                            }
                            io.to(gameId).emit('playerTurn', { playerId: game.players[game.currentPlayerIndex].id, playerName: game.players[game.currentPlayerIndex].name });
                            game.nextPlayerRunning = false;
                        }, 1200);
                        return;
                    case 'flop':
                        phase = 'turn'; msg = '🔄 Терн';
                        game.communityCards.push(game.deck.pop());
                        break;
                    case 'turn':
                        phase = 'river'; msg = '🌊 Ривер';
                        game.communityCards.push(game.deck.pop());
                        break;
                }
                game.phase = phase;
                game.currentBet = 0;
                game.players.forEach(p => { p.bet = 0; p.acted = false; });
                game.actionInProgress = false;
                io.to(gameId).emit('phaseChanged', { phase, message: msg });
                io.to(gameId).emit('gameUpdate', game);
                io.to(gameId).emit('unlockActions');
                game.currentPlayerIndex = 0;
                while (game.players[game.currentPlayerIndex].folded || game.players[game.currentPlayerIndex].chips === 0) {
                    game.currentPlayerIndex = (game.currentPlayerIndex + 1) % game.players.length;
                }
                io.to(gameId).emit('playerTurn', { playerId: game.players[game.currentPlayerIndex].id, playerName: game.players[game.currentPlayerIndex].name });
                game.nextPlayerRunning = false;
            }, 1500);
            return;
        }
        
        let ni = (game.currentPlayerIndex + 1) % game.players.length;
        let attempts = 0;
        while (attempts < game.players.length) {
            const p = game.players[ni];
            if (!p.folded && !p.acted && p.chips > 0) break;
            ni = (ni + 1) % game.players.length;
            attempts++;
        }
        
        if (attempts >= game.players.length) {
            game.players.forEach(p => { if (!p.folded && p.bet < game.currentBet && p.chips > 0) p.acted = false; });
            ni = 0;
            while (ni < game.players.length && (game.players[ni].folded || game.players[ni].acted || game.players[ni].chips === 0)) ni++;
            if (ni >= game.players.length) ni = 0;
        }
        
        game.currentPlayerIndex = ni;
        io.to(gameId).emit('playerTurn', { playerId: game.players[ni].id, playerName: game.players[ni].name });
        game.nextPlayerRunning = false;
    }

    function endGame(game, gameId) {
        game.actionInProgress = true;
        const results = game.players.map(p => {
            if (p.folded) return { name: p.name, cards: p.cards, handObj: null, handName: 'Сброс', isWinner: false };
            const hand = getBestHand(p.cards, game.communityCards);
            return { name: p.name, cards: p.cards, handObj: hand, handName: hand.name, rank: hand.rank, compare: hand.compare, isWinner: false };
        });
        
        const active = results.filter(r => r.handObj !== null);
        let winner = null;
        if (active.length === 0) {
            const lastNotFolded = game.players.find(p => !p.folded);
            winner = { name: lastNotFolded?.name, handName: 'Все сбросили' };
        } else {
            active.sort((a, b) => {
                if (a.rank !== b.rank) return b.rank - a.rank;
                for (let i = 0; i < Math.min(a.compare.length, b.compare.length); i++) {
                    if (a.compare[i] !== b.compare[i]) return b.compare[i] - a.compare[i];
                }
                return 0;
            });
            winner = active[0];
            winner.isWinner = true;
        }
        
        const winnerPlayer = game.players.find(p => p.name === winner.name);
        if (winnerPlayer) winnerPlayer.chips += game.pot;
        
        io.to(gameId).emit('gameEnd', {
            winner: winner.name,
            pot: game.pot,
            reason: winner.handName || 'Победа',
            allResults: results.map(r => ({ name: r.name, cards: r.cards, handName: r.handName, isWinner: r.name === winner.name }))
        });
        
        setTimeout(() => {
            game.phase = 'waiting';
            game.pot = 0;
            game.communityCards = [];
            game.actionInProgress = false;
            game.nextPlayerRunning = false;
            game.players.forEach(p => { p.cards = []; p.bet = 0; p.folded = false; p.acted = false; });
            io.to(gameId).emit('gameUpdate', game);
            io.to(gameId).emit('unlockActions');
        }, 8000);
    }

    socket.on('disconnect', () => {
        for (const gameId in games) {
            const game = games[gameId];
            const idx = game.players.findIndex(p => p.id === socket.id);
            if (idx !== -1) {
                game.players.splice(idx, 1);
                if (game.players.length === 0) delete games[gameId];
                else {
                    if (socket.id === game.hostId && game.players.length > 0) {
                        game.hostId = game.players[0].id;
                        game.players[0].isHost = true;
                    }
                    if (game.currentPlayerIndex >= game.players.length) game.currentPlayerIndex = 0;
                    io.to(gameId).emit('gameUpdate', game);
                }
            }
        }
    });
});

// ========== ГЛАВНОЕ ИЗМЕНЕНИЕ ДЛЯ RENDER ==========
const PORT = process.env.PORT || 3000;
http.listen(PORT, '0.0.0.0', () => {
    console.log(`🃏 Poker Server запущен!`);
    console.log(`📡 Порт: ${PORT}`);
    console.log(`🌍 Доступен по адресу: http://localhost:${PORT}`);
});