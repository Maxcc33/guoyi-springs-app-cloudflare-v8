import { useEffect, useState } from 'react';
import { Link, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { isLoggedIn, clearToken } from '@/lib/adminApi';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { LayoutDashboard, Newspaper, Package, Image, LogOut, ExternalLink, Settings, Sparkles, Menu } from 'lucide-react';

const navItems = [
  { path: '/admin', label: '仪表盘', icon: LayoutDashboard, exact: true },
  { path: '/admin/news', label: '新闻管理', icon: Newspaper },
  { path: '/admin/ai-content', label: 'AI内容运营', icon: Sparkles },
  { path: '/admin/products', label: '产品管理', icon: Package },
  { path: '/admin/banners', label: '轮播图管理', icon: Image },
  { path: '/admin/settings', label: '账号设置', icon: Settings },
];

function AdminNavigation({ pathname, username, onNavigate, onLogout }: {
  pathname: string; username: string; onNavigate?: () => void; onLogout: () => void;
}) {
  return <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
    <div className="shrink-0 p-6 pr-14 border-b border-white/10">
      <h2 className="text-xl font-bold">国益弹簧</h2>
      <p className="text-xs text-white/50 mt-1">运营管理后台</p>
    </div>
    <nav aria-label="后台主导航" className="flex-1 p-4 space-y-1">
      {navItems.map(item => {
        const active = item.exact ? pathname === item.path : pathname.startsWith(item.path);
        return <Link key={item.path} to={item.path} onClick={onNavigate} aria-current={active ? 'page' : undefined}
          className={`flex min-h-11 items-center gap-3 px-4 py-3 rounded-lg transition-all text-sm font-medium ${active ? 'bg-primary text-white' : 'text-white/70 hover:bg-white/10 hover:text-white'}`}>
          <item.icon className="w-5 h-5 shrink-0" />{item.label}
        </Link>;
      })}
    </nav>
    <div className="shrink-0 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-white/10">
      <div className="flex min-w-0 items-center gap-3 mb-3 px-2">
        <div className="w-8 h-8 shrink-0 bg-primary rounded-full flex items-center justify-center text-sm font-bold">{username[0]?.toUpperCase()}</div>
        <div className="min-w-0"><p className="truncate text-sm font-medium">{username}</p><p className="text-xs text-white/50">管理员</p></div>
      </div>
      <div className="space-y-1">
        <a href="/" target="_blank" rel="noopener noreferrer" onClick={onNavigate}
          className="flex min-h-11 items-center gap-2 px-4 py-2 text-sm text-white/70 hover:text-white hover:bg-white/10 rounded-lg transition-all">
          <ExternalLink className="w-4 h-4 shrink-0" />查看前台网站
        </a>
        <button onClick={onLogout} className="w-full flex min-h-11 items-center gap-2 px-4 py-2 text-sm text-white/70 hover:text-white hover:bg-white/10 rounded-lg transition-all">
          <LogOut className="w-4 h-4 shrink-0" />退出登录
        </button>
      </div>
    </div>
  </div>;
}

export default function AdminLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { if (!isLoggedIn()) navigate('/admin/login'); }, [navigate]);
  useEffect(() => { setMenuOpen(false); }, [location.pathname, location.search]);
  useEffect(() => {
    let viewportWidth = window.innerWidth;
    const closeOnDesktopResize = () => {
      const width = window.innerWidth;
      // A modal can remove WebKit's scrollbar and flip a breakpoint without
      // resizing the window. Only a real width change should dismiss the menu.
      if (width !== viewportWidth && window.matchMedia('(min-width: 1024px)').matches) setMenuOpen(false);
      viewportWidth = width;
    };
    window.addEventListener('resize', closeOnDesktopResize);
    return () => window.removeEventListener('resize', closeOnDesktopResize);
  }, []);
  const handleLogout = () => { setMenuOpen(false); clearToken(); navigate('/admin/login'); };
  const username = localStorage.getItem('admin_username') || 'admin';
  const currentPage = navItems.find(item => item.exact ? location.pathname === item.path : location.pathname.startsWith(item.path))?.label || '运营后台';

  return <div className="min-h-screen min-h-dvh bg-gray-100 lg:flex">
    <aside aria-label="桌面后台侧栏" className="hidden lg:flex fixed inset-y-0 left-0 z-30 w-64 flex-col bg-industrial-dark text-white">
      <AdminNavigation pathname={location.pathname} username={username} onLogout={handleLogout} />
    </aside>
    <div className="min-w-0 flex-1 lg:ml-64">
      <header className="sticky top-0 z-40 bg-industrial-dark text-white pt-[env(safe-area-inset-top)] lg:hidden">
        <div className="flex h-16 min-w-0 items-center gap-3 px-4">
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild><Button variant="ghost" size="icon" aria-label="打开导航菜单" className="h-11 w-11 shrink-0 text-white hover:bg-white/10 hover:text-white"><Menu className="h-6 w-6" /></Button></SheetTrigger>
            <SheetContent side="left" className="flex h-dvh w-72 max-w-[85vw] flex-col gap-0 border-0 bg-industrial-dark p-0 text-white [&>button]:h-11 [&>button]:w-11 [&>button]:flex [&>button]:items-center [&>button]:justify-center">
              <SheetTitle className="sr-only">后台导航菜单</SheetTitle>
              <SheetDescription className="sr-only">选择管理页面；点击遮罩或关闭按钮可返回当前内容。</SheetDescription>
              <AdminNavigation pathname={location.pathname} username={username} onNavigate={() => setMenuOpen(false)} onLogout={handleLogout} />
            </SheetContent>
          </Sheet>
          <div className="min-w-0"><p className="truncate text-base font-semibold">国益弹簧 · 运营后台</p><p className="truncate text-xs text-white/60">{currentPage}</p></div>
        </div>
      </header>
      <main id="admin-main" className="min-w-0 min-h-[calc(100dvh-4rem)] lg:min-h-screen [&_input]:text-base [&_textarea]:text-base [&_select]:text-base lg:[&_input]:text-sm lg:[&_textarea]:text-sm lg:[&_select]:text-sm"><Outlet /></main>
    </div>
  </div>;
}
