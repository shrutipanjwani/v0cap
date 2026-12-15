'use client';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { ReplayAccess } from './replay-link';
import Discovery from './discovery';

export default function ReplayGate({ children, purpose='replay' }: {children:ReactNode;purpose?:'replay'|'fork'}) {
  const router = useRouter();
  return <ReplayAccess purpose={purpose} dismiss={() => router.replace('/strategies')}
    background={<Discovery tab="strategies"/>}>{children}</ReplayAccess>;
}
