import { useState, useRef, useEffect } from 'react';
import { Send, Smile, MessageSquare } from 'lucide-react';

const QUICK_EMOJIS = ['🍿', '😂', '😮', '❤️', '🔥', '👏', '😭', '🎬', '🙌', '👀'];

export default function ChatPanel({
  messages,
  currentUserId,
  typingUser = '',
  isTheaterMode = false,
  onTypingChange,
  onSendMessage
}) {
  const [text, setText] = useState('');
  const [showEmojis, setShowEmojis] = useState(false);
  const bottomRef = useRef(null);
  const typingTimerRef = useRef(null);
  const isTypingRef = useRef(false);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    return () => clearTimeout(typingTimerRef.current);
  }, []);

  const handleTextChange = (val) => {
    setText(val);
    if (!onTypingChange) return;

    if (val.trim() && !isTypingRef.current) {
      isTypingRef.current = true;
      onTypingChange(true);
    }
    clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      if (isTypingRef.current) {
        isTypingRef.current = false;
        onTypingChange(false);
      }
    }, 1500);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    onSendMessage(text);
    setText('');
    setShowEmojis(false);
    clearTimeout(typingTimerRef.current);
    if (isTypingRef.current) {
      isTypingRef.current = false;
      onTypingChange?.(false);
    }
  };

  return (
    <aside
      className={`glass-panel flex flex-col rounded-2xl ${
        isTheaterMode ? 'h-[360px]' : 'h-[480px] lg:h-[calc(100vh-11rem)]'
      }`}
    >
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-purple-400" />
          <h3 className="text-sm font-semibold text-white">Room Chat</h3>
        </div>
        <span className="rounded-full bg-purple-500/15 px-2 py-0.5 text-[11px] font-medium text-purple-300">
          Live
        </span>
      </div>

      {/* Message list */}
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-zinc-500">
            <p className="text-sm">No messages yet</p>
            <p className="mt-1 text-xs">Say hi or react with an emoji 🍿</p>
          </div>
        ) : (
          messages.map((msg) => {
            const isMe = msg.senderId === currentUserId;
            const timeStr = new Date(msg.timestamp).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit'
            });
            return (
              <div key={msg.id} className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                <div className="mb-1 flex items-center gap-1.5 px-1">
                  <span className="text-[11px] font-medium text-zinc-400">
                    {isMe ? 'You' : msg.senderName}
                  </span>
                  <span className="text-[10px] text-zinc-600">{timeStr}</span>
                </div>
                <div
                  className={`max-w-[85%] break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
                    isMe
                      ? 'rounded-tr-sm gradient-accent text-white shadow-md shadow-purple-900/20'
                      : 'rounded-tl-sm border border-white/10 bg-white/5 text-zinc-100'
                  }`}
                >
                  {msg.message}
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {typingUser && (
        <div className="px-4 pb-1 text-[11px] italic text-purple-300">
          {typingUser} is typing...
        </div>
      )}

      {/* Emoji bar */}
      {showEmojis && (
        <div className="flex flex-wrap gap-1.5 border-t border-white/10 bg-[#12121d] px-3 py-2">
          {QUICK_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => handleTextChange(text + emoji)}
              className="rounded-lg p-1.5 text-lg transition hover:bg-white/10"
            >
              {emoji}
            </button>
          ))}
        </div>
      )}

      {/* Input */}
      <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t border-white/10 p-3">
        <button
          type="button"
          onClick={() => setShowEmojis((s) => !s)}
          className={`rounded-xl p-2 transition ${
            showEmojis ? 'bg-purple-600/20 text-purple-400' : 'text-zinc-400 hover:bg-white/10 hover:text-white'
          }`}
          title="Emojis"
        >
          <Smile className="h-5 w-5" />
        </button>
        <input
          type="text"
          value={text}
          onChange={(e) => handleTextChange(e.target.value)}
          placeholder="Message your friend..."
          className="flex-1 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-sm text-white placeholder-zinc-500 outline-none focus:border-purple-500"
        />
        <button
          type="submit"
          disabled={!text.trim()}
          className="flex h-9 w-9 items-center justify-center rounded-xl gradient-accent text-white transition hover:opacity-90 disabled:opacity-40"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </aside>
  );
}
