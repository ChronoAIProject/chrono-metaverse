import { render, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { ComponentProps } from 'react';
import { fakeViewFactory } from '../test/fakeView';
import { Viewer } from './Viewer';

it('restores the anchor label without replaying a door flight after a snapshot refresh', async () => {
  const { factory, views } = fakeViewFactory();
  const anchor = { spaceId: 'lobby', anchorId: 'door' };
  const props: ComponentProps<typeof Viewer> = {
    content: { mode: 'extended', links: [], members: [] },
    createView: factory,
    cutaway: null,
    focusedAnchor: anchor,
    focusedSpaceId: anchor.spaceId,
  };
  const page = render(<Viewer {...props} />);
  await waitFor(() => expect(views[0]?.focusAnchor).toHaveBeenLastCalledWith(anchor, true));
  const view = views[0]!;
  view.focusMember.mockClear();
  view.focusAnchor.mockClear();
  const content = { ...props.content! };
  page.rerender(<Viewer {...props} content={content} />);
  await waitFor(() => expect(view.focusAnchor).toHaveBeenCalledWith(anchor, false));
  expect(view.focusMember).not.toHaveBeenCalled();
  page.rerender(<Viewer {...props} content={content} focusedAnchor={{ ...anchor }} />);
  expect(view.focusAnchor).toHaveBeenLastCalledWith(anchor);
});
