import { useEffect, useRef, useState } from 'react';
import { Hash, Send } from 'lucide-react';
import { api } from '../api';
import type { Channel, ChatMessage } from '../types';
import { UserAvatar } from './UserAvatar';

interface Props {
  channel: Channel;
  messages: ChatMessage[];
  onMessageCreated: (msg: ChatMessage) => void;
}

export function TextChat({ channel, messages, onMessageCreated }: Props) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, channel.id]);

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const content = text.trim();
    if (!content || sending) return;
    setSending(true);
    try {
      const res = await api.sendMessage(channel.id, content);
      onMessageCreated(res.message);
      setText('');
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <header className="main-header">
        <div className="main-header-title">
          <Hash size={19} color="var(--text-muted)" />
          <span>{channel.name}</span>
        </div>
      </header>

      <div className="chat-messages">
        {messages.length === 0 && (
          <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>
            Nenhuma mensagem ainda em #{channel.name}. Comece a conversa!
          </p>
        )}
        {messages.map((msg) => (
          <div key={msg.id} className="chat-msg chat-msg-row">
            <UserAvatar displayName={msg.display_name} avatar={msg.avatar} size={34} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="chat-msg-header">
                <span className="chat-author">{msg.display_name}</span>
                {msg.role !== 'member' && (
                  <span className={`role-badge ${msg.role}`}>
                    {msg.role === 'owner' ? 'Dono' : 'Admin'}
                  </span>
                )}
                <span className="chat-time">
                  {new Date(msg.created_at).toLocaleTimeString('pt-BR', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
              <div className="chat-body">{msg.content}</div>
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      <div className="chat-input-wrap">
        <form className="chat-input-form" onSubmit={handleSend}>
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`Conversar em #${channel.name}`}
            maxLength={2000}
          />
          <button className="icon-btn" type="submit" disabled={sending} title="Enviar">
            <Send size={18} />
          </button>
        </form>
      </div>
    </>
  );
}
