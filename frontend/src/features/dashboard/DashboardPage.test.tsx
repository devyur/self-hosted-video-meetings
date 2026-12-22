import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Route, renderAt } from '../../test/render';
import { DashboardPage } from './DashboardPage';

const routes = <Route path="/dashboard" element={<DashboardPage />} />;

async function open() {
  const utils = renderAt('/dashboard', routes);
  await screen.findByRole('heading', { name: 'Host dashboard' });
  return utils;
}

const roomsTable = () => within(screen.getByRole('region', { name: 'Rooms' })).getByRole('table');
const filesTable = () => within(screen.getByRole('region', { name: 'Files and storage' })).getByRole('table');

afterEach(() => vi.restoreAllMocks());

describe('dashboard', () => {
  it('shows server, public access and storage', async () => {
    await open();
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText('Not set up')).toBeInTheDocument();
    expect(screen.getByText(/56\.9 MB/)).toBeInTheDocument();
  });

  it('lists rooms with type, occupancy and password', async () => {
    await open();
    const rows = within(roomsTable()).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getByRole('rowheader').textContent)).toEqual([
      'Friday catch-up',
      'Family Sunday',
      'Quick call',
      'Board game night',
    ]);
    expect(rows[0]).toHaveTextContent('3 / 4');
    expect(rows[2]).toHaveTextContent('2 / 2 · full');
    expect(rows[3]).toHaveTextContent(/Empty · removed in \d+ min/);
  });

  it('creates a room and shows its link', async () => {
    const { user } = await open();
    const form = screen.getByRole('form', { name: 'New room' });
    await user.type(within(form).getByLabelText('Name'), 'Book club');
    await user.click(within(form).getByRole('button', { name: 'Temporary' }));
    await user.click(within(form).getByRole('button', { name: 'Create room' }));
    expect(await within(form).findByRole('status')).toHaveTextContent(/Created Book club: http:\/\/host\.test\/r\/\w{16}/);
    expect(within(roomsTable()).getByRole('rowheader', { name: 'Book club' })).toBeInTheDocument();
  });

  it('shows validation errors from the server', async () => {
    const { user } = await open();
    const form = screen.getByRole('form', { name: 'New room' });
    await user.click(within(form).getByRole('button', { name: 'Create room' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Give the room a name.');
  });

  it('deletes a file after confirming', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Delete holiday-photos.zip' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Family Sunday'));
    await waitFor(() => expect(within(filesTable()).queryByText('holiday-photos.zip')).not.toBeInTheDocument());
  });

  it('keeps a file when the host cancels', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Delete trip-plan.pdf' }));
    expect(within(filesTable()).getByText('trip-plan.pdf')).toBeInTheDocument();
  });

  it('stops and starts the server', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Stop server' }));
    expect(await screen.findByText('Stopped')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start server' }));
    expect(await screen.findByText('Running')).toBeInTheDocument();
  });

  it('turns backups off', async () => {
    const { user } = await open();
    const toggle = screen.getByRole('switch', { name: 'Local backup' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(screen.getByRole('button', { name: 'Back up now' })).toBeDisabled();
  });

  it('saves limits and reports bad ones', async () => {
    const { backend, user } = await open();
    const form = screen.getByRole('form', { name: 'Limits' });
    const fileSize = within(form).getByLabelText('Max file size');
    await user.clear(fileSize);
    await user.type(fileSize, '100');
    await user.click(within(form).getByRole('button', { name: 'Save limits' }));
    expect(await within(form).findByText('Saved')).toBeInTheDocument();
    expect((await backend.services.host.getSettings()).maxFileBytes).toBe(100 * 1024 * 1024);

    const room = within(form).getByLabelText('Storage per room');
    await user.clear(room);
    await user.type(room, '999999');
    await user.click(within(form).getByRole('button', { name: 'Save limits' }));
    expect(await screen.findByText('Storage per room cannot be more than total storage.')).toBeInTheDocument();
    expect(within(form).queryByText('Saved')).not.toBeInTheDocument();
  });
});
