interface Props {
  displayName: string;
  avatar?: string | null;
  size?: number;
}

export function UserAvatar({ displayName, avatar, size = 32 }: Props) {
  const initial = (displayName.trim()[0] ?? '?').toUpperCase();
  if (avatar) {
    return (
      <img
        src={avatar}
        alt={displayName}
        className="user-avatar-img"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <div
      className="user-avatar-fallback"
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.44)) }}
    >
      {initial}
    </div>
  );
}
