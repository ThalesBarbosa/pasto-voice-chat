import { Compass, Plus } from 'lucide-react';
import type { Server } from '../types';

interface Props {
  servers: Server[];
  activeServerId: string | null;
  onSelectServer: (id: string) => void;
  onOpenCreate: () => void;
  onOpenJoin: () => void;
}

export function ServerSidebar({
  servers,
  activeServerId,
  onSelectServer,
  onOpenCreate,
  onOpenJoin,
}: Props) {
  return (
    <aside className="server-rail">
      {servers.map((srv) => {
        const initials = srv.name
          .split(/\s+/)
          .slice(0, 2)
          .map((w) => w[0]?.toUpperCase() ?? '')
          .join('');
        return (
          <button
            key={srv.id}
            className={`server-icon ${srv.id === activeServerId ? 'active' : ''}`}
            onClick={() => onSelectServer(srv.id)}
            title={`${srv.name} (${srv.role === 'owner' ? 'Dono' : srv.role === 'admin' ? 'Admin' : 'Membro'})`}
          >
            {initials || 'S'}
          </button>
        );
      })}

      <div className="rail-divider" />

      <button
        className="server-icon action"
        onClick={onOpenCreate}
        title="Criar Servidor"
      >
        <Plus size={22} />
      </button>

      <button
        className="server-icon action"
        onClick={onOpenJoin}
        title="Entrar em Servidor com Convite"
      >
        <Compass size={22} />
      </button>
    </aside>
  );
}
