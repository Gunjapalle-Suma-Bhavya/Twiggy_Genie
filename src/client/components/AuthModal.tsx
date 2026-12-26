import React, { useState } from 'react';
import { X, Copy, Check, ShieldCheck, Sparkles, Terminal } from 'lucide-react';
import { ALLERGENS, CITIES, apiFetch, type Diet, type UserProfile } from '../api';

interface Props {
  open: boolean;
  onClose: () => void;
  user: UserProfile | null;
  token: string | null;
  onAuth: (user: UserProfile, token: string) => void;
  onLogout: () => void;
}

export const AuthModal: React.FC<Props> = ({ open, onClose, user, token, onAuth, onLogout }) => {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(user?.name || '');
  const [diet, setDiet] = useState<Diet>(user?.diet || 'veg');
  const [allergens, setAllergens] = useState<string[]>(user?.allergens || []);
  const [city, setCity] = useState(user?.city || 'Bengaluru');
  const [address, setAddress] = useState(user?.address || '');
  const [budget, setBudget] = useState(user?.budget || 500);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  if (!open) return null;

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleCopy = (label: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(null), 1800);
  };

  const handleDemoLogin = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ user: UserProfile; token: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'demo@twiggy.in', password: 'twiggy123' }),
      });
      onAuth(res.user, res.token);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'login') {
        const res = await apiFetch<{ user: UserProfile; token: string }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        onAuth(res.user, res.token);
      } else {
        const res = await apiFetch<{ user: UserProfile; token: string }>('/api/auth/signup', {
          method: 'POST',
          body: JSON.stringify({ email, password, name, diet, allergens, city, address: address || undefined, budget }),
        });
        onAuth(res.user, res.token);
      }
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleProfileSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ user: UserProfile }>(
        '/api/me',
        {
          method: 'PATCH',
          body: JSON.stringify({ name, diet, allergens, city, address, budget: Number(budget) }),
        },
        token
      );
      onAuth(res.user, token);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        twiggy: {
          url: `${window.location.origin}/mcp`,
          headers: { Authorization: `Bearer ${token ?? '<YOUR_TOKEN>'}` },
        },
      },
    },
    null,
    2
  );

  return (
    <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-zinc-200 overflow-hidden max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-100 bg-gradient-to-r from-orange-50 to-amber-50">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-orange-600" />
            <h2 className="font-bold text-zinc-900">
              {user ? 'Your Profile & MCP Access' : mode === 'login' ? 'Sign in to Twiggy Genie' : 'Create Account'}
            </h2>
          </div>
          {user && (
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-white/80 text-zinc-500 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="p-6 space-y-5">
          {error && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm px-4 py-2.5">
              {error}
            </div>
          )}

          {!user ? (
            <>
              <button
                onClick={handleDemoLogin}
                disabled={busy}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 text-white font-semibold py-2.5 shadow-sm hover:from-orange-600 hover:to-amber-600 transition cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                Instant Demo Login (Aarav · Veg · No Peanut · Bengaluru)
              </button>

              <div className="relative text-center">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-zinc-200" />
                </div>
                <span className="relative bg-white px-3 text-xs text-zinc-400">or use email</span>
              </div>

              <div className="flex rounded-xl bg-zinc-100 p-1">
                <button
                  onClick={() => setMode('login')}
                  className={`flex-1 py-1.5 text-sm font-medium rounded-lg transition cursor-pointer ${
                    mode === 'login' ? 'bg-white shadow-xs text-zinc-900' : 'text-zinc-500'
                  }`}
                >
                  Login
                </button>
                <button
                  onClick={() => setMode('signup')}
                  className={`flex-1 py-1.5 text-sm font-medium rounded-lg transition cursor-pointer ${
                    mode === 'signup' ? 'bg-white shadow-xs text-zinc-900' : 'text-zinc-500'
                  }`}
                >
                  Sign Up
                </button>
              </div>

              <form onSubmit={handleAuthSubmit} className="space-y-3.5">
                {mode === 'signup' && (
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Full name"
                    className="w-full rounded-xl border border-zinc-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                  />
                )}
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email address"
                  className="w-full rounded-xl border border-zinc-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                />
                <input
                  required
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
                  className="w-full rounded-xl border border-zinc-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                />
                {mode === 'signup' && (
                  <div className="grid grid-cols-2 gap-3">
                    <select
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="rounded-xl border border-zinc-200 px-3 py-2 text-sm bg-white"
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <select
                      value={diet}
                      onChange={(e) => setDiet(e.target.value as Diet)}
                      className="rounded-xl border border-zinc-200 px-3 py-2 text-sm bg-white"
                    >
                      <option value="veg">Vegetarian</option>
                      <option value="jain">Jain</option>
                      <option value="eggetarian">Eggetarian</option>
                      <option value="nonveg">Non-Veg</option>
                    </select>
                  </div>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full rounded-xl bg-zinc-900 text-white font-semibold py-2.5 text-sm hover:bg-zinc-800 transition cursor-pointer"
                >
                  {busy ? 'Please wait…' : mode === 'login' ? 'Sign In' : 'Create Account'}
                </button>
              </form>
            </>
          ) : (
            <form onSubmit={handleProfileSave} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-zinc-500">Name</label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-zinc-200 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-zinc-500">City</label>
                  <select
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-zinc-200 px-3 py-2 text-sm bg-white"
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-zinc-500">Diet Guardrail</label>
                  <select
                    value={diet}
                    onChange={(e) => setDiet(e.target.value as Diet)}
                    className="mt-1 w-full rounded-xl border border-zinc-200 px-3 py-2 text-sm bg-white"
                  >
                    <option value="veg">Vegetarian</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-Veg</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-zinc-500">Default Budget (₹)</label>
                  <input
                    type="number"
                    min={50}
                    value={budget}
                    onChange={(e) => setBudget(Number(e.target.value))}
                    className="mt-1 w-full rounded-xl border border-zinc-200 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-medium text-zinc-500">Delivery Address</label>
                <input
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-zinc-200 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-zinc-500 block mb-1.5">
                  Allergens (hard-blocked in code)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {ALLERGENS.map((a) => {
                    const active = allergens.includes(a);
                    return (
                      <button
                        type="button"
                        key={a}
                        onClick={() => toggleAllergen(a)}
                        className={`px-3 py-1 rounded-full text-xs font-medium border transition cursor-pointer ${
                          active
                            ? 'bg-rose-600 border-rose-600 text-white'
                            : 'bg-white border-zinc-200 text-zinc-600 hover:border-rose-300'
                        }`}
                      >
                        {a.replace('_', ' ')}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl bg-zinc-950 text-zinc-100 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 font-semibold text-orange-400">
                    <Terminal className="w-3.5 h-3.5" /> Connect Cursor / Claude Desktop / Inspector
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy('mcp', mcpSnippet)}
                    className="inline-flex items-center gap-1 text-zinc-300 hover:text-white cursor-pointer"
                  >
                    {copied === 'mcp' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied === 'mcp' ? 'Copied' : 'Copy JSON'}
                  </button>
                </div>
                <pre className="text-[11px] font-mono text-zinc-300 overflow-x-auto max-h-28">{mcpSnippet}</pre>
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => {
                    onLogout();
                    onClose();
                  }}
                  className="text-sm font-medium text-rose-600 hover:text-rose-700 cursor-pointer"
                >
                  Log out
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold px-5 py-2 text-sm transition cursor-pointer"
                >
                  {busy ? 'Saving…' : 'Save Profile'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
