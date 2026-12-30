import React, { useEffect, useState } from 'react';
import { getAvatarBgColor, getAvatarInitial } from '../lib/userProfile';

export interface UserAvatarProps {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  size?: number;
  className?: string;
}

export const UserAvatar: React.FC<UserAvatarProps> = ({
  userId,
  displayName,
  avatarUrl,
  size = 32,
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);

  const showImage = Boolean(avatarUrl && !imgFailed);
  const bgColor = getAvatarBgColor(userId);
  const initial = getAvatarInitial(displayName);
  const fontSize = Math.max(12, Math.round(size * 0.44));

  return (
    <span
      role="img"
      aria-label={displayName || '用户头像'}
      style={{
        width: `${size}px`,
        height: `${size}px`,
        backgroundColor: showImage ? undefined : bgColor,
        fontSize: `${fontSize}px`,
      }}
      className={`inline-flex items-center justify-center rounded-full overflow-hidden shrink-0 select-none border border-black/10 dark:border-white/15 font-semibold text-white leading-none ${className}`}
    >
      {showImage ? (
        <img
          src={avatarUrl!}
          alt={displayName || '用户头像'}
          className="w-full h-full object-cover block"
          loading="eager"
          decoding="async"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <span aria-hidden="true">{initial}</span>
      )}
    </span>
  );
};
