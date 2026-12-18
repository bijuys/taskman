import { useOfflineImageUrl } from '../hooks/useOfflineImageUrl';

interface UserAvatarProps {
  avatarUrl: string | null;
  displayName?: string;
  email: string;
  size?: number;
}

function getInitials(displayName: string | undefined, email: string): string {
  const source = (displayName || '').trim() || email;
  const words = source.split(/[\s@._-]+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function UserAvatar({ avatarUrl, displayName, email, size = 36 }: UserAvatarProps) {
  const resolved = useOfflineImageUrl(avatarUrl);
  const label = displayName?.trim() || email;

  if (resolved) {
    return (
      <img
        src={resolved}
        alt={`${label} profile picture`}
        className="user-avatar-img"
        style={{ inlineSize: size, blockSize: size }}
      />
    );
  }

  return (
    <span
      className="user-avatar-fallback"
      style={{
        inlineSize: size,
        blockSize: size,
        fontSize: Math.max(11, Math.round(size * 0.38)),
      }}
      aria-hidden="true"
    >
      {getInitials(displayName, email)}
    </span>
  );
}
