import { useState } from "react";
import { BrowserRouter as Router, Routes, Route, Navigate, useNavigate, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import { ChatProvider } from "./chat";
import { GameProvider } from "./game";
import { LeaderboardProvider } from "./leaderboard";

// Components
import Navbar from "./components/Navbar";
import LandingScreen from "./components/LandingScreen";
import LoginScreen from "./components/LoginScreen";
import RegisterScreen from "./components/RegisterScreen";
import GameLobby from "./components/GameLobby";
import GameScreen from "./components/GameScreen";
import ChatScreen from "./components/ChatScreen";
import LeaderboardScreen from "./components/LeaderboardScreen";
import ProfileScreen from "./components/ProfileScreen";

function ProtectedRoute({ children }) {
  const { isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  if (!isAuthenticated) {
    navigate("/login", { replace: true, state: { from: location } });
    return null;
  }
  return children;
}

function App() {
  const [showChat, setShowChat] = useState(false);

  return (
    <Router>
      <AuthProvider>
        <ChatProvider>
          <GameProvider>
            <LeaderboardProvider>
              <Navbar showChat={showChat} setShowChat={setShowChat} />
              <Routes>
                <Route path="/" element={<LandingScreen />} />
                <Route path="/login" element={<LoginScreen />} />
                <Route path="/register" element={<RegisterScreen />} />
                <Route
                  path="/lobby"
                  element={
                    <ProtectedRoute>
                      <GameLobby />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/game/:gameType"
                  element={
                    <ProtectedRoute>
                      <GameScreen />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/chat"
                  element={
                    <ProtectedRoute>
                      <ChatScreen />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/leaderboard"
                  element={
                    <ProtectedRoute>
                      <LeaderboardScreen />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/profile"
                  element={
                    <ProtectedRoute>
                      <ProfileScreen />
                    </ProtectedRoute>
                  }
                />
              </Routes>
              {showChat && <ChatScreen onClose={() => setShowChat(false)} />}
            </LeaderboardProvider>
          </GameProvider>
        </ChatProvider>
      </AuthProvider>
    </Router>
  );
}

export default App;
