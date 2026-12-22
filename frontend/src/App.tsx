import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { StateScreen } from './components/StateCard';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { RoomPage } from './features/room/RoomPage';

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="/dashboard" element={<DashboardPage />} />
      <Route path="/r/:token" element={<RoomPage />} />
      <Route
        path="*"
        element={
          <StateScreen
            icon="link"
            tone="warn"
            title="Page not found"
            actions={
              <Link className="btn btn-primary" to="/dashboard">
                Go to the dashboard
              </Link>
            }
          >
            <p>Check the link you were sent.</p>
          </StateScreen>
        }
      />
    </Routes>
  );
}
