import { createContext, useContext, useState, useEffect } from 'react';
import { api } from '../utils/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('wt_token');
    if (!token) {
      setLoading(false);
      return;
    }
    api
      .get('/auth/me')
      .then((res) => setUser(res.data.user))
      .catch(() => {
        localStorage.removeItem('wt_token');
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const login = async (email, password) => {
    const res = await api.post('/auth/login', { email, password });
    localStorage.setItem('wt_token', res.data.token);
    setUser(res.data.user);
    return res.data.user;
  };

  const register = async (username, email, password) => {
    const res = await api.post('/auth/register', { username, email, password });
    localStorage.setItem('wt_token', res.data.token);
    setUser(res.data.user);
    return res.data.user;
  };

  const joinAsGuest = async (username) => {
    const res = await api.post('/auth/guest', { username });
    localStorage.setItem('wt_token', res.data.token);
    setUser(res.data.user);
    return res.data.user;
  };

  const uploadAvatar = async (file) => {
    const formData = new FormData();
    formData.append('avatar', file);
    const res = await api.post('/auth/avatar', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    });
    if (res.data.token) {
      localStorage.setItem('wt_token', res.data.token);
    }
    if (res.data.user) {
      setUser(res.data.user);
    } else {
      setUser((prev) => (prev ? { ...prev, avatar_url: res.data.avatar_url } : prev));
    }
    return res.data.avatar_url;
  };

  const updateProfile = async (username) => {
    const res = await api.patch('/auth/profile', { username });
    if (res.data.token) {
      localStorage.setItem('wt_token', res.data.token);
    }
    setUser(res.data.user);
    return res.data.user;
  };

  const logout = () => {
    localStorage.removeItem('wt_token');
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, register, joinAsGuest, uploadAvatar, updateProfile, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
