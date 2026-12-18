import { Wheat } from 'lucide-react';

export function Logo({ size = 18 }: { size?: number }) {
  return <Wheat size={size} strokeWidth={2} aria-hidden="true" />;
}
