import { useEffect, useState } from 'react';
import { Copy, Shield, X } from 'lucide-react';
import { api } from '../api';
import type { Channel, ChannelType, Member, Server } from '../types';
import { UserAvatar } from './UserAvatar';

export function CreateServerModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (server: Server) => void;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const res = await api.createServer(name);
      onCreated(res.server);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar servidor');
    }
  }

  return (
    <div className="modal-backdrop">
      <form className="modal-card" onSubmit={submit}>
        <div className="modal-header">
          <span>Criar Servidor</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {error && <div className="error-banner">{error}</div>}
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Nome do servidor"
          required
          autoFocus
        />
        <button className="btn-primary" type="submit">
          Criar
        </button>
      </form>
    </div>
  );
}

export function JoinServerModal({
  onClose,
  onJoined,
}: {
  onClose: () => void;
  onJoined: (server: Server) => void;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const res = await api.joinServer(code);
      onJoined(res.server);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Código inválido');
    }
  }

  return (
    <div className="modal-backdrop">
      <form className="modal-card" onSubmit={submit}>
        <div className="modal-header">
          <span>Entrar em Servidor</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {error && <div className="error-banner">{error}</div>}
        <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
          Você entrará com o perfil padrão de Membro (acesso às salas de texto e áudio/vídeo).
        </p>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Código de convite (ex: A1B2C3D4)"
          required
          autoFocus
        />
        <button className="btn-primary" type="submit">
          Entrar
        </button>
      </form>
    </div>
  );
}

export function CreateChannelModal({
  serverId,
  initialType,
  onClose,
  onCreated,
}: {
  serverId: string;
  initialType: ChannelType;
  onClose: () => void;
  onCreated: (channel: Channel) => void;
}) {
  const [name, setName] = useState('');
  const [type, setType] = useState<ChannelType>(initialType);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const res = await api.createChannel(serverId, name, type);
      onCreated(res.channel);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar sala');
    }
  }

  return (
    <div className="modal-backdrop">
      <form className="modal-card" onSubmit={submit}>
        <div className="modal-header">
          <span>Nova Sala</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {error && <div className="error-banner">{error}</div>}
        <select value={type} onChange={(e) => setType(e.target.value as ChannelType)}>
          <option value="text">Chat de Texto</option>
          <option value="voice">Áudio e Vídeo (com Streaming de Tela)</option>
        </select>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={type === 'text' ? 'ex: avisos' : 'ex: Jogatina'}
          required
          autoFocus
        />
        <button className="btn-primary" type="submit">
          Criar Sala
        </button>
      </form>
    </div>
  );
}

export function MembersModal({
  server,
  onClose,
}: {
  server: Server;
  onClose: () => void;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const res = await api.listMembers(server.id);
      setMembers(res.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao listar membros');
    }
  };

  useEffect(() => {
    load();
  }, [server.id]);

  async function toggleAdmin(member: Member) {
    const nextRole = member.role === 'admin' ? 'member' : 'admin';
    try {
      await api.updateMemberRole(server.id, member.user_id, nextRole);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar permissão');
    }
  }

  function copyInvite() {
    navigator.clipboard.writeText(server.invite_code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="modal-backdrop">
      <div className="modal-card">
        <div className="modal-header">
          <span>Membros — {server.name}</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'var(--bg-darkest)',
            padding: '8px 12px',
            borderRadius: 6,
            fontSize: 13,
          }}
        >
          <span>
            Convite: <strong>{server.invite_code}</strong>
          </span>
          <button className="btn-secondary" onClick={copyInvite} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <Copy size={14} />
            <span>{copied ? 'Copiado!' : 'Copiar'}</span>
          </button>
        </div>

        {error && <div className="error-banner">{error}</div>}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 300, overflowY: 'auto' }}>
          {members.map((m) => (
            <div key={m.user_id} className="member-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <UserAvatar displayName={m.display_name} avatar={m.avatar} size={32} />
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-bright)' }}>
                    {m.display_name}{' '}
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>@{m.username}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {m.role === 'owner' ? 'Dono do Servidor' : m.role === 'admin' ? 'Administrador' : 'Membro'}
                  </div>
                </div>
              </div>

              {server.role === 'owner' && m.role !== 'owner' && (
                <button
                  className="btn-secondary"
                  onClick={() => toggleAdmin(m)}
                  style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12 }}
                >
                  <Shield size={13} />
                  <span>{m.role === 'admin' ? 'Remover Admin' : 'Tornar Admin'}</span>
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
