import React from 'react';

interface SkeletonProps {
  className?: string;
  width?: string | number;
  height?: string | number;
  circle?: boolean;
}

export const Skeleton: React.FC<SkeletonProps> = ({
  className = '',
  width,
  height,
  circle = false,
}) => {
  const style: React.CSSProperties = {
    width: width,
    height: height,
  };

  return (
    <div
      className={`bg-bg-dark animate-pulse ${circle ? 'rounded-full' : 'rounded-md'} ${className}`}
      style={style}
    />
  );
};

interface SkeletonListProps {
  count?: number;
  itemHeight?: number;
  gap?: number;
  className?: string;
}

export const SkeletonList: React.FC<SkeletonListProps> = ({
  count = 5,
  itemHeight = 60,
  gap = 8,
  className = '',
}) => {
  return (
    <div className={`flex flex-col ${className}`} style={{ gap }}>
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton key={i} height={itemHeight} className="w-full" />
      ))}
    </div>
  );
};

interface SkeletonCardProps {
  className?: string;
}

export const SkeletonCard: React.FC<SkeletonCardProps> = ({ className = '' }) => {
  return (
    <div className={`bg-bg-card border border-border rounded-lg p-4 space-y-3 ${className}`}>
      <div className="flex items-center gap-3">
        <Skeleton circle width={40} height={40} />
        <div className="flex-1 space-y-2">
          <Skeleton height={16} className="w-3/4" />
          <Skeleton height={12} className="w-1/2" />
        </div>
      </div>
      <Skeleton height={60} className="w-full" />
      <div className="flex gap-2">
        <Skeleton height={24} className="w-16" />
        <Skeleton height={24} className="w-16" />
      </div>
    </div>
  );
};

export default Skeleton;
