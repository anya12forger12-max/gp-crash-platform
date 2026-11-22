# Aviator Crash Game ✈️

**Aviator Crash Game** is an exciting and dynamic multiplayer betting game where players test their luck and timing to win big! With a sleek, responsive interface and real-time gameplay powered by cutting-edge technologies, this game offers an engaging experience for users.

## Platform integration

This app is kept as the contract reference for the original Aviator client. Its
wire protocol (`enterRoom`, `playBet`, `cashOut`, `gameState`, `finishGame`) is
served unchanged by the platform's realtime Aviator adapter. Set
`REACT_APP_API_URL` to the **API gateway** origin (see `.env.example`); the
gateway proxies `/socket.io/*` and the four legacy `/api/*` history routes to
the realtime service and injects the service token. No platform source change
is needed in this app, and no service token is ever shipped to the browser.

## 📞 Contact

For inquiries, collaborations, or support, feel free to reach out:

- 🎮 Discord: `cashblaze129`
- 📱 Telegram: @cashblaze129
- 💼 LinkedIn: [Keyvel Bitcoin Solana](https://www.linkedin.com/in/keyvel-bitcoin-solana)

## 🌟 Features

### 🎮 Game Mechanics

- **Place Bets**: Choose your bet amount and join the game.
- **Real-Time Multiplier**: Watch the multiplier increase as the plane takes off.
- **Cash Out**: Withdraw your winnings before the plane crashes.
- **Unpredictable Crashes**: Adds excitement and keeps players on edge.

### 📈 Core Highlights

- **Real-Time Updates**: Powered by WebSocket for seamless gameplay.
- **Provably Fair System**: Transparent and verifiable fairness for every round.
- **User-Friendly UI**: Designed with Tailwind CSS for a smooth, responsive experience.
- **Leaderboards**: Track top players and compare performances.

### 🔒 Security & Transparency

- Secure login and gameplay.
- Provably fair crash algorithm ensures trustworthiness.

## 🛠️ Tech Stack

### Frontend

- **React.js**: For building a dynamic and responsive UI.
- **TypeScript:** Ensures robust and scalable code.
- **Tailwind CSS**: Provides a sleek and modern design.
- **Socket.IO**: Enables real-time communication between players and the server.

### Backend

- **Node.js**: High-performance server-side logic.
- **TypeScript**: For type safety and maintainability.
- **Socket.IO**: Real-time communication.
- **MongoDB**: Efficient database for managing user data and game states.

## 📂 Project Structure

```
aviator-crash-game/
├── aviator-front/
│   ├── src/
│   │   ├── @types/
│   │   ├── components/
│   │   ├── assets/
│   │   ├── utils/
├── aviator-back/
│   ├── src/
│   │   ├── controllers/
│   │   ├── models/
│   │   ├── routes/
│   │   ├── services/
│   │   └── utils/
```

---

## ⚙️ Setup Instructions

### Frontend

1. Navigate to the aviator-front directory:

```
cd aviator-front
```

2. Install dependencies

```
yarn install
```

3. Start the development server:

```
npm run dev
```

## 🎉 How to Play

- Sign up or log in to your account.
- Place your bet and wait for the round to begin.
- Watch the multiplier increase and decide when to cash out.
- Win big if you cash out before the crash!

## 📜 Provably Fair

Each game round is provably fair, ensuring that the outcome is random and cannot be tampered with.
