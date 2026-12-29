import { useState } from 'react';
import { changePassword } from '@/lib/adminApi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Save, AlertCircle, CheckCircle } from 'lucide-react';

export default function Settings() {
  const [form, setForm] = useState({ oldPassword: '', newPassword: '', confirmPassword: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  const set = (key: string, value: string) => setForm(f => ({ ...f, [key]: value }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.newPassword !== form.confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    if (form.newPassword.length < 6) {
      setError('新密码至少需要 6 位');
      return;
    }
    setError('');
    setSuccess(false);
    setSaving(true);
    try {
      await changePassword(form.oldPassword, form.newPassword);
      setSuccess(true);
      setForm({ oldPassword: '', newPassword: '', confirmPassword: '' });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '修改失败');
    } finally {
      setSaving(false);
    }
  };

  const username = localStorage.getItem('admin_username') || 'admin';

  return (
    <div className="min-w-0 w-full p-4 sm:p-6 lg:p-8 max-w-2xl">
      <div className="mb-6 sm:mb-8">
        <h1 className="text-2xl sm:text-3xl font-bold text-industrial-dark break-words">账号设置</h1>
        <p className="text-secondary mt-1">管理您的账号信息</p>
      </div>

      <Card className="min-w-0 border-none shadow-sm mb-6">
        <CardHeader className="p-4 sm:p-6"><CardTitle className="text-xl sm:text-2xl">账号信息</CardTitle></CardHeader>
        <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <div className="w-12 h-12 sm:w-16 sm:h-16 shrink-0 bg-primary rounded-full flex items-center justify-center text-2xl font-bold text-white">
              {username[0]?.toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-lg sm:text-xl font-semibold text-industrial-dark [overflow-wrap:anywhere]">{username}</p>
              <p className="text-secondary">管理员</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="min-w-0 border-none shadow-sm">
        <CardHeader className="p-4 sm:p-6"><CardTitle className="text-xl sm:text-2xl">修改密码</CardTitle></CardHeader>
        <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
          {error && (
            <div className="flex items-start gap-2 text-red-600 bg-red-50 p-3 rounded-lg mb-4 text-sm">
              <AlertCircle className="w-4 h-4 shrink-0" /><span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{error}</span>
            </div>
          )}
          {success && (
            <div className="flex items-start gap-2 text-green-600 bg-green-50 p-3 rounded-lg mb-4 text-sm">
              <CheckCircle className="w-4 h-4 shrink-0" /><span className="min-w-0 flex-1 break-words">密码修改成功！</span>
            </div>
          )}
          <form onSubmit={handleSubmit} className="min-w-0 space-y-4">
            <div className="min-w-0 space-y-2">
              <Label>当前密码</Label>
              <Input
                className="min-w-0 w-full h-11 sm:h-10"
                type="password"
                value={form.oldPassword}
                onChange={e => set('oldPassword', e.target.value)}
                placeholder="请输入当前密码"
                required
              />
            </div>
            <div className="min-w-0 space-y-2">
              <Label>新密码</Label>
              <Input
                className="min-w-0 w-full h-11 sm:h-10"
                type="password"
                value={form.newPassword}
                onChange={e => set('newPassword', e.target.value)}
                placeholder="至少 6 位"
                required
              />
            </div>
            <div className="min-w-0 space-y-2">
              <Label>确认新密码</Label>
              <Input
                className="min-w-0 w-full h-11 sm:h-10"
                type="password"
                value={form.confirmPassword}
                onChange={e => set('confirmPassword', e.target.value)}
                placeholder="再次输入新密码"
                required
              />
            </div>
            <Button type="submit" className="h-11 sm:h-10 w-full sm:w-auto bg-primary hover:bg-primary-hover gap-2" disabled={saving}>
              <Save className="w-4 h-4" /> {saving ? '保存中...' : '修改密码'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
