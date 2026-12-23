import { useState, useEffect, useMemo } from 'react';
import type { AppProps } from './App';
import type { AppRoute } from './routing/routes';
import { createPublicClient, previewTokenFromHash, shareTokenFromHash } from './core/api/client';
import { PreviewPage } from './space/PreviewPage';
import { SpacePage } from './space/SpacePage';
import { UniversePage } from './space/UniversePage';

function useFragment(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return hash;
}

const publicClient = (share: string | null, universe?: string) =>
  createPublicClient({ share, universe });

export default function SceneRoute({
  route,
  createClient = publicClient,
  createView,
}: AppProps & {
  readonly route: Extract<AppRoute, { kind: 'space' | 'universe' | 'preview' }>;
}) {
  const fragment = useFragment();
  const share = shareTokenFromHash(fragment);
  useEffect(() => {
    if (route.kind === 'universe')
      window.history.replaceState(
        window.history.state,
        '',
        `/s/${encodeURIComponent(route.universeId)}${window.location.search}${window.location.hash}`,
      );
  }, [route]);
  const client = useMemo(
    () => (route.kind === 'preview' ? createClient(null) : createClient(share, undefined)),
    [createClient, share, route.kind],
  );

  switch (route.kind) {
    case 'space':
      return (
        <SpacePage
          key={`${route.spaceId}#${share ?? ''}`}
          spaceId={route.spaceId}
          client={client}
          hasShareToken={share !== null}
          createView={createView}
        />
      );
    case 'universe':
      return (
        <UniversePage
          native
          key={`${route.universeId}#${share ?? ''}`}
          universeId={route.universeId}
          client={client}
          hasShareToken={share !== null}
          createView={createView}
        />
      );
    case 'preview': {
      const token = previewTokenFromHash(fragment);
      return (
        <PreviewPage key={token ?? ''} token={token} client={client} createView={createView} />
      );
    }
  }
}
