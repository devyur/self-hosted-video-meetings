import { screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { FRIDAY, Route, renderAt } from '../../test/render';
import { RoomPage } from './RoomPage';

it('frees the seat when the meeting page goes away without pressing Leave', async () => {
  const { backend, user, unmount } = renderAt(`/r/${FRIDAY.token}`, <Route path="/r/:token" element={<RoomPage />} />);
  await screen.findByRole('heading', { name: 'Friday catch-up' });
  await user.type(screen.getByLabelText('Your name'), 'Alex');
  await user.type(screen.getByLabelText('Room password'), FRIDAY.password);
  await user.click(screen.getByRole('button', { name: 'Join meeting' }));
  await screen.findByRole('region', { name: 'Participants' });

  unmount(); // e.g. the browser's Back button
  await waitFor(async () => {
    const rooms = await backend.services.host.listRooms();
    expect(rooms.find((r) => r.id === FRIDAY.roomId)?.participantCount).toBe(3);
  });
});

it('offers the host a way back to the dashboard, but not guests', async () => {
  const { Route: R } = await import('../../test/render');
  const { DashboardPage } = await import('../dashboard/DashboardPage');
  const { user } = renderAt(
    '/dashboard',
    <>
      <R path="/dashboard" element={<DashboardPage />} />
      <R path="/r/:token" element={<RoomPage />} />
    </>,
  );
  await user.click(await screen.findByRole('link', { name: 'Join Family Sunday' }));
  await user.click(await screen.findByRole('link', { name: 'Back to dashboard' }));
  expect(await screen.findByRole('heading', { name: 'Host dashboard' })).toBeInTheDocument();
});

it('does not show the dashboard link to someone who came by invite link', async () => {
  renderAt(`/r/${FRIDAY.token}`, <Route path="/r/:token" element={<RoomPage />} />);
  await screen.findByRole('heading', { name: 'Friday catch-up' });
  expect(screen.queryByRole('link', { name: 'Back to dashboard' })).not.toBeInTheDocument();
});
