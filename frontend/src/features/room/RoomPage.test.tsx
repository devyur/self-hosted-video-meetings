import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FRIDAY, QUICK_CALL_TOKEN, Route, renderAt } from '../../test/render';
import { RoomPage } from './RoomPage';

const routes = <Route path="/r/:token" element={<RoomPage />} />;

async function openFriday(options = {}) {
  const utils = renderAt(`/r/${FRIDAY.token}`, routes, options);
  await screen.findByRole('heading', { name: 'Friday catch-up' });
  return utils;
}

async function joinFriday(name = 'Alex') {
  const utils = await openFriday();
  const { user } = utils;
  await user.type(screen.getByLabelText('Your name'), name);
  await user.type(screen.getByLabelText('Room password'), FRIDAY.password);
  await user.click(screen.getByRole('button', { name: 'Join meeting' }));
  await screen.findByRole('region', { name: 'Participants' });
  return utils;
}

describe('pre-join', () => {
  it('shows the room, a head count without names, and device choices', async () => {
    await openFriday();
    expect(screen.getByText(/3 people are in the meeting · room holds 4/)).toBeInTheDocument();
    expect(screen.queryByText(/Sam Rivera/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Camera')).toHaveDisplayValue('Integrated Webcam'));
    expect(screen.getByLabelText('Microphone')).toHaveDisplayValue('Microphone Array (Realtek)');
    expect(screen.getByText(/Nothing is sent until you press Join/)).toBeInTheDocument();
  });

  it('remembers the display name from last time', async () => {
    localStorage.setItem('vm.displayName', 'Remembered');
    await openFriday();
    expect(screen.getByLabelText('Your name')).toHaveValue('Remembered');
  });

  it('lets you join with camera and mic off', async () => {
    const { user } = await openFriday();
    await user.click(screen.getByRole('button', { name: 'Use camera' }));
    await user.click(screen.getByRole('button', { name: 'Use microphone' }));
    expect(screen.getByText(/Joining with camera and microphone off/)).toBeInTheDocument();
    expect(screen.getByText('Camera is off. You can turn it on later.')).toBeInTheDocument();
  });

  it('asks for a name before joining', async () => {
    const { user } = await openFriday();
    await user.click(screen.getByRole('button', { name: 'Join meeting' }));
    expect(screen.getByText('Enter a name so others know who you are.')).toBeInTheDocument();
  });

  it('shows a wrong password next to the field', async () => {
    const { user } = await openFriday();
    await user.type(screen.getByLabelText('Your name'), 'Alex');
    await user.type(screen.getByLabelText('Room password'), 'nope');
    await user.click(screen.getByRole('button', { name: 'Join meeting' }));
    expect(await screen.findByText(/That password doesn't match/)).toBeInTheDocument();
    expect(screen.getByLabelText('Room password')).toHaveAttribute('aria-invalid', 'true');
  });

  it('explains a full room', async () => {
    const { user } = renderAt(`/r/${QUICK_CALL_TOKEN}`, routes);
    await screen.findByRole('heading', { name: 'Quick call' });
    expect(screen.queryByLabelText('Room password')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Your name'), 'Alex');
    await user.click(screen.getByRole('button', { name: 'Join meeting' }));
    expect(await screen.findByRole('heading', { name: 'This room is full' })).toBeInTheDocument();
    expect(screen.getByText(/allows 2 people/)).toBeInTheDocument();
  });

  it('explains a dead link', async () => {
    renderAt('/r/doesnotexist', routes);
    expect(await screen.findByRole('heading', { name: "This link doesn't work" })).toBeInTheDocument();
  });

  it('explains a stopped host and retries', async () => {
    const { backend, user } = renderAt(`/r/${FRIDAY.token}`, routes);
    await act(async () => {
      await backend.services.host.stopServer();
    });
    await screen.findByRole('heading', { name: 'Friday catch-up' }); // preview loaded before the stop
    await user.type(screen.getByLabelText('Your name'), 'Alex');
    await user.type(screen.getByLabelText('Room password'), FRIDAY.password);
    await user.click(screen.getByRole('button', { name: 'Join meeting' }));
    expect(await screen.findByRole('heading', { name: "The host isn't reachable" })).toBeInTheDocument();

    await act(async () => {
      await backend.services.host.startServer();
    });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Friday catch-up' })).toBeInTheDocument();
  });
});

describe('meeting', () => {
  it('shows everyone, with you marked, and saves your name for next time', async () => {
    await joinFriday();
    const stage = screen.getByRole('region', { name: 'Participants' });
    const tiles = within(stage).getAllByRole('article');
    expect(tiles.map((t) => t.getAttribute('aria-label'))).toEqual(['Sam Rivera', 'Maya Chen', 'Leo Novak', 'Alex (you)']);
    expect(screen.getByText('4 of 4')).toBeInTheDocument();
    expect(tiles[0]).toHaveClass('speaking');
    expect(within(tiles[0]).getByText('Speaking')).toBeInTheDocument();
    expect(within(tiles[2]).getByRole('img', { name: 'Microphone off' })).toBeInTheDocument();
    expect(within(tiles[1]).getByText('Camera off')).toBeInTheDocument();
    expect(localStorage.getItem('vm.displayName')).toBe('Alex');
  });

  it('sends a chat message that shows with your name', async () => {
    const { user } = await joinFriday();
    await user.type(screen.getByLabelText('Message'), 'Hello all{Enter}');
    const list = screen.getByRole('list', { name: 'Messages' });
    expect(await within(list).findByText('Hello all')).toBeInTheDocument();
    expect(within(list).getAllByRole('listitem').at(-1)).toHaveTextContent('Alex');
    expect(screen.getByLabelText('Message')).toHaveValue('');
  });

  it('shows notices when someone joins or writes, but not chat notices while chat is open', async () => {
    const { backend, user } = await joinFriday();
    act(() => {
      backend.simulateChat(FRIDAY.roomId, 'p_sam', 'ping');
    });
    expect(screen.queryByText('New message from Sam Rivera')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close panel' }));
    act(() => {
      backend.simulateChat(FRIDAY.roomId, 'p_sam', 'ping again');
    });
    expect(screen.getByText('New message from Sam Rivera')).toBeInTheDocument();
  });

  it('mutes and hides another participant only for you', async () => {
    const { user } = await joinFriday();
    await user.click(screen.getByRole('button', { name: 'Volume for Leo Novak' }));
    await user.click(screen.getByRole('button', { name: 'Mute for me' }));
    await user.click(screen.getByRole('button', { name: "Hide Leo Novak's video for you" }));
    const leo = screen.getByRole('article', { name: 'Leo Novak' });
    expect(within(leo).getByText('Muted for you')).toBeInTheDocument();
    expect(within(leo).getByText('Video hidden for you')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Volume for Alex/ })).not.toBeInTheDocument();
  });

  it('sets one person’s volume from 0 to 200% for you only', async () => {
    const { user } = await joinFriday();
    await user.click(screen.getByRole('button', { name: 'Volume for Sam Rivera' }));
    const dialog = screen.getByRole('dialog', { name: "Sam Rivera's volume" });
    const slider = within(dialog).getByRole('slider', { name: "Sam Rivera's volume" });
    expect(slider).toHaveValue('100');
    expect(slider).toHaveAttribute('max', '200');

    fireEvent.change(slider, { target: { value: '150' } });
    const sam = screen.getByRole('article', { name: 'Sam Rivera' });
    expect(within(sam).getByText('Volume 150% for you')).toBeInTheDocument();
    expect(within(dialog).getByText('150%')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Reset to 100%' }));
    expect(within(sam).queryByText(/Volume .* for you/)).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: "Sam Rivera's volume" })).not.toBeInTheDocument();
  });

  it('shows how loud each person is', async () => {
    await joinFriday();
    const bars = (name: string) => screen.getByRole('article', { name }).querySelector('.level-bars');
    // Sam is the active speaker; Leo has his mic off, so he shows the mic-off icon instead.
    await waitFor(() => expect(Number(bars('Sam Rivera')?.getAttribute('data-lit'))).toBeGreaterThan(0));
    expect(bars('Leo Novak')).toBeNull();
    expect(Number(bars('Alex (you)')?.getAttribute('data-lit'))).toBeGreaterThan(0); // from your mic
  });

  it('turns your mic and camera off through the server', async () => {
    const { user } = await joinFriday();
    await user.click(screen.getByRole('button', { name: 'Mute' }));
    await user.click(screen.getByRole('button', { name: 'Stop video' }));
    const me = screen.getByRole('article', { name: 'Alex (you)' });
    expect(await within(me).findByRole('img', { name: 'Microphone off' })).toBeInTheDocument();
    expect(within(me).getByText('Camera off')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unmute' })).toBeInTheDocument();
  });

  it('focuses one participant and goes back to the grid', async () => {
    const { user } = await joinFriday();
    await user.click(screen.getByRole('button', { name: 'Focus on Maya Chen' }));
    const stage = screen.getByRole('region', { name: 'Participants' });
    expect(stage).toHaveClass('focus');
    expect(within(stage).getAllByRole('article')[0]).toHaveAccessibleName('Maya Chen');
    await user.click(screen.getByRole('button', { name: 'Back to grid' }));
    expect(stage).not.toHaveClass('focus');
  });

  it('renames you without leaving', async () => {
    const { user } = await joinFriday();
    await user.click(screen.getByRole('button', { name: 'Name' }));
    const input = screen.getByLabelText('Display name');
    await user.clear(input);
    await user.type(input, 'Alexandra{Enter}');
    expect(await screen.findByRole('article', { name: 'Alexandra (you)' })).toBeInTheDocument();
    expect(localStorage.getItem('vm.displayName')).toBe('Alexandra');
  });

  it('lists files, uploads one and rejects one that is too big', async () => {
    const { user } = await joinFriday();
    await user.click(screen.getByRole('tab', { name: 'Files · 3' }));
    const list = screen.getByRole('list', { name: 'Shared files' });
    expect(within(list).getAllByRole('listitem').map((li) => within(li).getByTitle(/./).textContent)).toEqual([
      'route-map.png',
      'trip-plan.pdf',
      'shared-budget.xlsx',
    ]);

    await user.upload(screen.getByLabelText('Upload files'), new File(['hello'], 'hello.txt', { type: 'text/plain' }));
    expect(await within(list).findByText('hello.txt')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Files · 4' })).toBeInTheDocument();

    const big = new File(['x'], 'huge.mov');
    Object.defineProperty(big, 'size', { value: 51 * 1024 * 1024 });
    await user.upload(screen.getByLabelText('Upload files'), big);
    expect(screen.getByRole('alert')).toHaveTextContent('huge.mov is 51 MB. Files can be up to 50 MB.');
  });

  it('shows reconnecting, then a lost connection that recovers', async () => {
    const { backend, user } = await joinFriday();
    act(() => {
      backend.simulateConnection(FRIDAY.roomId, { state: 'reconnecting', quality: 'poor', latencyMs: 420, packetLossPct: 9 });
    });
    expect(screen.getByText(/Reconnecting… your connection dropped · 9% packet loss · 420 ms/)).toBeInTheDocument();

    await act(async () => {
      await backend.services.host.stopServer();
    });
    expect(screen.getByRole('heading', { name: 'Connection to the host was lost' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rejoin now' }));
    expect(screen.getByRole('heading', { name: 'Connection to the host was lost' })).toBeInTheDocument();

    await act(async () => {
      await backend.services.host.startServer();
    });
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Connection to the host was lost' })).not.toBeInTheDocument());
    expect(screen.getAllByText('Connected').length).toBeGreaterThan(0);
  });

  it('leaves, frees the seat, and can rejoin', async () => {
    const { backend, user } = await joinFriday();
    await user.click(screen.getByRole('button', { name: 'Leave' }));
    expect(await screen.findByRole('heading', { name: 'You left Friday catch-up' })).toBeInTheDocument();
    const rooms = await backend.services.host.listRooms();
    expect(rooms.find((r) => r.id === FRIDAY.roomId)?.participantCount).toBe(3);

    await user.click(screen.getByRole('button', { name: 'Rejoin' }));
    expect(await screen.findByRole('heading', { name: 'Friday catch-up' })).toBeInTheDocument();
    expect(screen.getByLabelText('Your name')).toHaveValue('Alex');
  });
});
