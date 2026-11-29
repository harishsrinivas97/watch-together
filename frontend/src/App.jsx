import { useState, useEffect } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import LandingPage from './pages/LandingPage';
import DashboardPage from './pages/DashboardPage';
import MovieRoomPage from './pages/MovieRoomPage';

function parseRoomFromUrl() {
  const match = window.location.pathname.match(/^\/room\/([A-Za-z0-9_-]+)/);
  if (!match) return null;
  const params = new URLSearchParams(window.location.search);
  return {
    roomId: match[1].toUpperCase(),
    inviteToken: params.get('token') || ''
  };
}

function AppContent() {
  const { user, loading } = useAuth();
  const [activeRoom, setActiveRoom] = useState(() => parseRoomFromUrl());

  useEffect(() => {
    const onPopState = () => {
      setActiveRoom(parseRoomFromUrl());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const enterRoom = (roomId, inviteToken = '') => {
    const url = inviteToken ? `/room/${roomId}?token=${inviteToken}` : `/room/${roomId}`;
    window.history.pushState({}, '', url);
    setActiveRoom({ roomId, inviteToken });
  };

  const exitRoom = () => {
    window.history.pushState({}, '', '/');
    setActiveRoom(null);
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#09090f] text-zinc-400">
        Loading Watch Together...
      </div>
    );
  }

  if (!user) {
    return <LandingPage pendingJoinInfo={activeRoom} onAuthenticated={() => {}} />;
  }

  if (activeRoom) {
    return (
      <MovieRoomPage
        roomId={activeRoom.roomId}
        inviteToken={activeRoom.inviteToken}
        onExitRoom={exitRoom}
      />
    );
  }

  return <DashboardPage onEnterRoom={enterRoom} />;
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
