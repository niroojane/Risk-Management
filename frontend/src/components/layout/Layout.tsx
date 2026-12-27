import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { useSyncReferenceRows } from '@/hooks/useWorkspace';

export const Layout = () => {
  useSyncReferenceRows();
  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <main className="flex-1 overflow-auto">
        <div className="container mx-auto p-10">
          <Outlet />
        </div>
      </main>
    </div>
  );
};
