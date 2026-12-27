import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Flame,
  History,
  Link2,
  Loader2,
  MapPin,
  Mic,
  MicOff,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  ALLERGENS,
  CUISINES,
  apiFetch,
  type Cart,
  type ChatMessage,
  type Dish,
  type FavoriteOrder,
  type GroupCart,
  type Order,
  type Restaurant,
  type ToolTrace,
  type UserProfile,
} from './api';
import { MarkdownText } from './components/MarkdownText';
import { ToolTracePanel } from './components/ToolTracePanel';
import { AuthModal } from './components/AuthModal';

type Tab = 'chat' | 'explore' | 'orders' | 'group';

const LIFECYCLE = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

function getTimeSuggestion(): { label: string; chips: string[] } {
  const hour = new Date().getHours();
  if (hour < 11) {
    return {
      label: 'Breakfast',
      chips: [
        'South Indian breakfast under ₹300',
        'Something light and quick in 25 min',
        'Order from R007, whatever they recommend',
      ],
    };
  }
  if (hour < 16) {
    return {
      label: 'Lunch',
      chips: [
        'Order something spicy under 300 in 30 minutes',
        'Bhai spicy paneer biryani dikhao',
        'Order 10 paneer biryanis for the office',
      ],
    };
  }
  if (hour < 19) {
    return {
      label: 'Evening',
      chips: [
        'A dessert under 150',
        'Chaat or light snack under 250',
        'Something nice',
      ],
    };
  }
  return {
    label: 'Dinner',
    chips: [
      'Order something spicy under 300 in 30 minutes',
      'Jain food, gluten free',
      'Order 10 paneer biryanis for the office',
    ],
  };
}

function DietBadge({ vegType, jain }: { vegType: string; jain?: boolean }) {
  const color =
    vegType === 'veg' ? 'border-emerald-600 text-emerald-600' : vegType === 'egg' ? 'border-amber-500 text-amber-500' : 'border-rose-600 text-rose-600';
  const dot =
    vegType === 'veg' ? 'bg-emerald-600' : vegType === 'egg' ? 'bg-amber-500' : 'bg-rose-600';
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`inline-flex items-center justify-center w-3.5 h-3.5 border rounded-[3px] ${color}`}>
        <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />
      </span>
      {jain && (
        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
          JAIN
        </span>
      )}
    </span>
  );
}

export default function App() {
  const groupMatch = window.location.pathname.match(/^\/group\/([A-Za-z0-9]+)$/);
  const sharedGroupCode = groupMatch ? groupMatch[1].toUpperCase() : null;

  const [token, setToken] = useState<string | null>(() => localStorage.getItem('twiggy_token'));
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [booting, setBooting] = useState(true);
  const [agentInfo, setAgentInfo] = useState<{ mode: string; provider: string; model: string } | null>(null);

  const [tab, setTab] = useState<Tab>(sharedGroupCode ? 'group' : 'chat');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Core data state
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [favorites, setFavorites] = useState<FavoriteOrder[]>([]);

  // Chat state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamStatus, setStreamStatus] = useState('');
  const [liveTraces, setLiveTraces] = useState<ToolTrace[]>([]);
  const [liveDraft, setLiveDraft] = useState('');
  const [pendingPreview, setPendingPreview] = useState<{
    confirmation_id: string;
    total: number;
    requires_high_value_confirm: boolean;
  } | null>(null);

  // Voice ordering (Bonus)
  const [listening, setListening] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const recognitionRef = useRef<unknown>(null);

  // Explore state
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [selectedRest, setSelectedRest] = useState<Restaurant | null>(null);
  const [menuDishes, setMenuDishes] = useState<Dish[]>([]);
  const [exploreQuery, setExploreQuery] = useState('');
  const [exploreCuisine, setExploreCuisine] = useState('All');
  const [showUnsafe, setShowUnsafe] = useState(true);

  // Group order state
  const [groupCart, setGroupCart] = useState<GroupCart | null>(null);
  const [groupCodeInput, setGroupCodeInput] = useState(sharedGroupCode || '');
  const [groupTitle, setGroupTitle] = useState('');
  const [guestName, setGuestName] = useState('');
  const [guestDishId, setGuestDishId] = useState('D0001');
  const [guestAllergens, setGuestAllergens] = useState<string[]>([]);

  const chatEndRef = useRef<HTMLDivElement>(null);

  const showToast = useCallback((type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 3500);
  }, []);

  const refreshCart = useCallback(async (tok: string) => {
    try {
      const c = await apiFetch<Cart>('/api/cart', {}, tok);
      setCart(c);
    } catch {
      /* ignore */
    }
  }, []);

  const refreshOrders = useCallback(async (tok: string) => {
    try {
      const res = await apiFetch<{ orders: Order[]; favorites: FavoriteOrder[] }>('/api/orders', {}, tok);
      setOrders(res.orders);
      setFavorites(res.favorites);
    } catch {
      /* ignore */
    }
  }, []);

  const refreshRestaurants = useCallback(
    async (tok: string, q = exploreQuery, cuisine = exploreCuisine) => {
      try {
        const params = new URLSearchParams({ limit: '40', respect_profile: 'false' });
        if (q.trim()) params.set('query', q.trim());
        if (cuisine !== 'All') params.set('cuisine', cuisine);
        const res = await apiFetch<{ restaurants: Restaurant[] }>(`/api/restaurants?${params}`, {}, tok);
        setRestaurants(res.restaurants);
      } catch {
        /* ignore */
      }
    },
    [exploreCuisine, exploreQuery]
  );

  // Boot: health check + session restore (auto-login? Wait: show login modal nicely with 1-click Demo)
  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((h) => setAgentInfo({ mode: h.agent_mode, provider: h.agent_provider, model: h.agent_model }))
      .catch(() => {});

    if (sharedGroupCode) {
      apiFetch<GroupCart>(`/api/groups/${sharedGroupCode}`)
        .then(setGroupCart)
        .catch(() => {});
    }

    if (!token) {
      setBooting(false);
      if (!sharedGroupCode) setAuthOpen(true);
      return;
    }

    apiFetch<{ user: UserProfile; favorites: FavoriteOrder[] }>('/api/me', {}, token)
      .then(async (res) => {
        setUser(res.user);
        setFavorites(res.favorites);
        const hist = await apiFetch<{ messages: ChatMessage[] }>('/api/chat/history', {}, token);
        setMessages(hist.messages);
        await Promise.all([refreshCart(token), refreshOrders(token), refreshRestaurants(token, '', 'All')]);
      })
      .catch(() => {
        localStorage.removeItem('twiggy_token');
        setToken(null);
        if (!sharedGroupCode) setAuthOpen(true);
      })
      .finally(() => setBooting(false));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // G3: Live order tracking SSE stream
  useEffect(() => {
    if (!token || !user) return;
    const es = new EventSource(`/api/orders/stream?token=${encodeURIComponent(token)}`);
    es.addEventListener('order_update', (ev) => {
      try {
        const updated = JSON.parse((ev as MessageEvent).data) as Order;
        setOrders((prev) => {
          const exists = prev.some((o) => o.id === updated.id);
          return exists ? prev.map((o) => (o.id === updated.id ? updated : o)) : [updated, ...prev];
        });
        showToast('ok', `Order ${updated.id} → ${updated.status}`);
      } catch {
        /* ignore */
      }
    });
    return () => es.close();
  }, [token, user, showToast]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveDraft, liveTraces, streaming]);

  const handleAuth = async (u: UserProfile, tok: string) => {
    setUser(u);
    setToken(tok);
    localStorage.setItem('twiggy_token', tok);
    const hist = await apiFetch<{ messages: ChatMessage[] }>('/api/chat/history', {}, tok);
    setMessages(hist.messages);
    await Promise.all([refreshCart(tok), refreshOrders(tok), refreshRestaurants(tok, '', 'All')]);
  };

  const handleLogout = () => {
    localStorage.removeItem('twiggy_token');
    setToken(null);
    setUser(null);
    setCart(null);
    setOrders([]);
    setMessages([]);
    setPendingPreview(null);
    setAuthOpen(true);
  };

  const speakText = (txt: string) => {
    if (!ttsEnabled || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const clean = txt.replace(/[*_`>#]/g, '');
    const utter = new SpeechSynthesisUtterance(clean.slice(0, 320));
    utter.lang = 'en-IN';
    window.speechSynthesis.speak(utter);
  };

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || !token || streaming) return;
    setInput('');
    setTab('chat');
    setMessages((prev) => [...prev, { role: 'user', content }]);
    setStreaming(true);
    setStreamStatus('Connecting to Twiggy MCP…');
    setLiveTraces([]);
    setLiveDraft('');

    try {
      const resp = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: content }),
      });

      if (!resp.ok || !resp.body) {
        throw new Error(`Chat stream failed (${resp.status})`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = '';
      let finalReply = '';
      const collectedTraces: ToolTrace[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            const payloadStr = line.slice(5).trim();
            if (!payloadStr) continue;
            try {
              const payload = JSON.parse(payloadStr);
              if (currentEvent === 'status') {
                setStreamStatus(payload.text);
              } else if (currentEvent === 'tool_call') {
                collectedTraces.push(payload as ToolTrace);
                setLiveTraces([...collectedTraces]);
              } else if (currentEvent === 'token') {
                finalReply += payload.chunk;
                setLiveDraft(finalReply);
              } else if (currentEvent === 'done') {
                const replyText = payload.reply || finalReply;
                setMessages((prev) => [
                  ...prev,
                  {
                    role: 'assistant',
                    content: replyText,
                    tool_trace: payload.tool_trace || collectedTraces,
                    pending_confirmation_id: payload.pending_confirmation_id,
                    requires_high_value_confirm: payload.requires_high_value_confirm,
                    options: payload.options,
                  },
                ]);
                if (payload.cart) setCart(payload.cart);
                if (payload.pending_confirmation_id) {
                  setPendingPreview({
                    confirmation_id: payload.pending_confirmation_id,
                    total: payload.cart?.total ?? 0,
                    requires_high_value_confirm: Boolean(payload.requires_high_value_confirm),
                  });
                } else if (payload.placed_order_id) {
                  setPendingPreview(null);
                  void refreshOrders(token);
                }
                speakText(replyText);
              } else if (currentEvent === 'error') {
                showToast('err', payload.error || 'Agent error');
              }
            } catch {
              /* ignore malformed chunk */
            }
          }
        }
      }
    } catch (err) {
      showToast('err', (err as Error).message);
    } finally {
      setStreaming(false);
      setStreamStatus('');
      setLiveDraft('');
      setLiveTraces([]);
    }
  };

  const toggleVoiceInput = () => {
    const SpeechRecognition =
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      showToast('err', 'Voice recognition is not supported in this browser.');
      return;
    }
    if (listening) {
      (recognitionRef.current as { stop?: () => void })?.stop?.();
      setListening(false);
      return;
    }
    const rec = new (SpeechRecognition as new () => {
      lang: string;
      interimResults: boolean;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onend: () => void;
      onerror: () => void;
      start: () => void;
      stop: () => void;
    })();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript ?? '';
      if (transcript) {
        setInput(transcript);
        void sendMessage(transcript);
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handleClearChat = async () => {
    if (!token) return;
    await apiFetch('/api/chat/history', { method: 'DELETE' }, token);
    setMessages([]);
    setPendingPreview(null);
  };

  const handleOpenMenu = async (rest: Restaurant) => {
    if (!token) return;
    setSelectedRest(rest);
    try {
      const res = await apiFetch<{ restaurant: Restaurant; dishes: Dish[] }>(
        `/api/restaurants/${rest.id}/menu?include_unsafe=true`,
        {},
        token
      );
      setSelectedRest(res.restaurant);
      setMenuDishes(res.dishes);
    } catch (err) {
      showToast('err', (err as Error).message);
    }
  };

  const handleAddDish = async (dishId: string, replace = false) => {
    if (!token) return;
    try {
      const c = await apiFetch<Cart>(
        '/api/cart/items',
        { method: 'POST', body: JSON.stringify({ dish_id: dishId, quantity: 1, replace_cart: replace }) },
        token
      );
      setCart(c);
      setPendingPreview(null);
      showToast('ok', `Added ${dishId} to cart`);
    } catch (err) {
      const msg = (err as Error).message;
      if (/already contains items from/i.test(msg)) {
        if (window.confirm(`${msg}\n\nReplace your cart with this restaurant?`)) {
          void handleAddDish(dishId, true);
        }
      } else {
        showToast('err', msg);
      }
    }
  };

  const handleUpdateQty = async (dishId: string, qty: number) => {
    if (!token) return;
    try {
      const c = await apiFetch<Cart>(
        `/api/cart/items/${dishId}`,
        { method: 'PATCH', body: JSON.stringify({ quantity: qty }) },
        token
      );
      setCart(c);
      setPendingPreview(null);
    } catch (err) {
      showToast('err', (err as Error).message);
    }
  };

  const handleCartPreview = async () => {
    if (!token) return;
    try {
      const res = await apiFetch<{
        confirmation_id: string;
        requires_high_value_confirm: boolean;
        cart: Cart;
      }>('/api/orders/preview', { method: 'POST' }, token);
      setPendingPreview({
        confirmation_id: res.confirmation_id,
        total: res.cart.total,
        requires_high_value_confirm: res.requires_high_value_confirm,
      });
      showToast('ok', `Preview ready (${res.confirmation_id}). Click Confirm to place.`);
    } catch (err) {
      showToast('err', (err as Error).message);
    }
  };

  const handleCartPlaceOrder = async (highValueConfirmed = false) => {
    if (!token || !pendingPreview) return;
    try {
      const order = await apiFetch<Order>(
        '/api/orders',
        {
          method: 'POST',
          body: JSON.stringify({
            confirmation_id: pendingPreview.confirmation_id,
            high_value_confirmed: highValueConfirmed,
          }),
        },
        token
      );
      setPendingPreview(null);
      await Promise.all([refreshCart(token), refreshOrders(token)]);
      setTab('orders');
      showToast('ok', `Order ${order.id} placed!`);
    } catch (err) {
      showToast('err', (err as Error).message);
    }
  };

  const handleCancelOrder = async (id: string) => {
    if (!token) return;
    try {
      await apiFetch(`/api/orders/${id}/cancel`, { method: 'POST' }, token);
      await refreshOrders(token);
      showToast('ok', `Order ${id} cancelled`);
    } catch (err) {
      showToast('err', (err as Error).message);
    }
  };

  const handleAdvanceOrder = async (id: string) => {
    if (!token) return;
    try {
      await apiFetch(`/api/orders/${id}/advance`, { method: 'POST' }, token);
      await refreshOrders(token);
    } catch (err) {
      showToast('err', (err as Error).message);
    }
  };

  const handleCreateGroup = async () => {
    if (!token) return;
    try {
      const gc = await apiFetch<GroupCart>(
        '/api/groups',
        { method: 'POST', body: JSON.stringify({ title: groupTitle || undefined }) },
        token
      );
      setGroupCart(gc);
      setGroupCodeInput(gc.code);
      showToast('ok', `Created group order ${gc.code}`);
    } catch (err) {
      showToast('err', (err as Error).message);
    }
  };

  const handleLoadGroup = async () => {
    if (!groupCodeInput.trim()) return;
    try {
      const gc = await apiFetch<GroupCart>(`/api/groups/${groupCodeInput.trim().toUpperCase()}`);
      setGroupCart(gc);
    } catch (err) {
      showToast('err', (err as Error).message);
    }
  };

  const handleAddGroupItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupCart) return;
    try {
      const gc = await apiFetch<GroupCart>(`/api/groups/${groupCart.code}/items`, {
        method: 'POST',
        body: JSON.stringify({
          participant_name: guestName || user?.name || 'Friend',
          dish_id: guestDishId.trim().toUpperCase(),
          quantity: 1,
          allergens: guestAllergens,
        }),
      });
      setGroupCart(gc);
      showToast('ok', `Added ${guestDishId.toUpperCase()} to group cart`);
    } catch (err) {
      showToast('err', (err as Error).message);
    }
  };

  const handleImportGroup = async () => {
    if (!token || !groupCart) return;
    try {
      const c = await apiFetch<Cart>(`/api/groups/${groupCart.code}/import`, { method: 'POST' }, token);
      setCart(c);
      setTab('chat');
      showToast('ok', `Imported group order ${groupCart.code} into your cart!`);
    } catch (err) {
      showToast('err', (err as Error).message);
    }
  };

  const activeOrdersCount = useMemo(
    () => orders.filter((o) => !['DELIVERED', 'CANCELLED'].includes(o.status)).length,
    [orders]
  );

  const timeSuggestion = useMemo(() => getTimeSuggestion(), []);

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-orange-500" />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 rounded-xl px-4 py-2.5 text-sm font-medium shadow-lg flex items-center gap-2 border ${
            toast.type === 'ok'
              ? 'bg-zinc-900 text-white border-zinc-700'
              : 'bg-rose-600 text-white border-rose-500'
          }`}
        >
          {toast.type === 'ok' ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertTriangle className="w-4 h-4" />}
          {toast.text}
        </div>
      )}

      {/* Top Navigation */}
      <header className="sticky top-0 z-30 bg-white/85 backdrop-blur-md border-b border-zinc-200/80">
        <div className="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center shadow-sm">
              <Sparkles className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="font-extrabold text-base tracking-tight text-zinc-900 flex items-center gap-2">
                Twiggy Genie
                <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  MCP /mcp
                </span>
              </div>
              {agentInfo && (
                <p className="text-[11px] text-zinc-500 hidden sm:block">
                  {agentInfo.mode === 'llm' ? `${agentInfo.provider} · ${agentInfo.model}` : 'Built-in MCP engine · 120 restaurants'}
                </p>
              )}
            </div>
          </div>

          <nav className="flex items-center gap-1 bg-zinc-100 p-1 rounded-xl">
            {(
              [
                ['chat', 'Genie', Bot],
                ['explore', 'Explore', Store],
                ['orders', 'Orders', History],
                ['group', 'Group', Users],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                onClick={() => {
                  setTab(id);
                  if (id === 'explore' && token && restaurants.length === 0) void refreshRestaurants(token);
                }}
                className={`relative flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition cursor-pointer ${
                  tab === id ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span className="hidden sm:inline">{label}</span>
                {id === 'orders' && activeOrdersCount > 0 && (
                  <span className="w-2 h-2 rounded-full bg-orange-500 animate-pulse" />
                )}
              </button>
            ))}
          </nav>

          <button
            onClick={() => setAuthOpen(true)}
            className="flex items-center gap-2 rounded-xl border border-zinc-200 bg-white hover:border-orange-300 px-3 py-1.5 text-xs transition cursor-pointer shadow-2xs"
          >
            {user ? (
              <>
                <span className="hidden md:flex items-center gap-1 text-zinc-500">
                  <MapPin className="w-3.5 h-3.5 text-orange-500" />
                  {user.city}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold uppercase text-[10px]">
                  {user.diet}
                </span>
                {user.allergens.length > 0 && (
                  <span className="hidden lg:inline px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 font-semibold text-[10px]">
                    no {user.allergens.join(', ')}
                  </span>
                )}
              </>
            ) : (
              <span className="font-semibold text-orange-600">Sign In</span>
            )}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-5">
        {tab === 'chat' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 h-[calc(100vh-7.5rem)] min-h-[580px]">
            {/* Chat Column */}
            <section className="lg:col-span-8 flex flex-col bg-white rounded-2xl border border-zinc-200 shadow-xs overflow-hidden">
              {/* Chat Header */}
              <div className="px-5 py-3 border-b border-zinc-100 flex items-center justify-between bg-gradient-to-r from-white to-orange-50/40">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-orange-100 text-orange-600 flex items-center justify-center">
                    <Bot className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-zinc-900">Genie Assistant</div>
                    <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
                      <ShieldCheck className="w-3 h-3 text-emerald-600" />
                      Allergen, diet & confirmation guardrails enforced in code
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => setTtsEnabled((v) => !v)}
                    title="Toggle voice replies"
                    className={`p-2 rounded-lg border text-xs transition cursor-pointer ${
                      ttsEnabled ? 'bg-orange-50 border-orange-200 text-orange-600' : 'border-zinc-200 text-zinc-500 hover:bg-zinc-50'
                    }`}
                  >
                    {ttsEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                  </button>
                  <button
                    onClick={handleClearChat}
                    title="Clear conversation"
                    className="p-2 rounded-lg border border-zinc-200 text-zinc-500 hover:bg-zinc-50 transition cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Messages */}
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {messages.length === 0 && (
                  <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto py-6">
                    <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-500 text-white flex items-center justify-center shadow-md mb-4">
                      <Sparkles className="w-7 h-7" />
                    </div>
                    <h1 className="text-xl font-bold text-zinc-900 mb-1.5">
                      {timeSuggestion.label} cravings{user ? `, ${user.name.split(' ')[0]}` : ''}?
                    </h1>
                    <p className="text-sm text-zinc-500 mb-5">
                      Ask in English or Hinglish — by voice or text. Every action calls the live Twiggy MCP server with your safety profile.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2">
                      {favorites.length > 0 && (
                        <button
                          onClick={() => void sendMessage('Order my usual')}
                          className="text-xs font-medium px-3.5 py-2 rounded-full bg-orange-50 border border-orange-200 text-orange-700 hover:bg-orange-100 transition cursor-pointer"
                        >
                          ⭐ Your usual from {favorites[0].restaurant_name}?
                        </button>
                      )}
                      {timeSuggestion.chips.map((chip) => (
                        <button
                          key={chip}
                          onClick={() => void sendMessage(chip)}
                          className="text-xs font-medium px-3.5 py-2 rounded-full bg-zinc-50 border border-zinc-200 text-zinc-700 hover:border-orange-300 hover:bg-orange-50 transition cursor-pointer"
                        >
                          {chip}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {messages.map((m, idx) => (
                  <div key={idx} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[85%] rounded-2xl px-4 py-3 ${
                        m.role === 'user'
                          ? 'bg-zinc-900 text-white text-sm rounded-br-sm shadow-xs'
                          : 'bg-[#FAF8F5] border border-zinc-200/80 rounded-bl-sm'
                      }`}
                    >
                      {m.role === 'assistant' && m.tool_trace && <ToolTracePanel traces={m.tool_trace} />}
                      {m.role === 'user' ? (
                        <div className="whitespace-pre-wrap">{m.content}</div>
                      ) : (
                        <>
                          <MarkdownText content={m.content} />
                          {m.options && m.options.length > 0 && (
                            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {m.options.map((opt) => (
                                <button
                                  key={`${opt.restaurant_id}-${opt.dish_id}`}
                                  type="button"
                                  disabled={streaming}
                                  onClick={() =>
                                    void sendMessage(
                                      `Add ${opt.quantity}x ${opt.dish_name} (${opt.dish_id}) from ${opt.restaurant_name} (${opt.restaurant_id}) to my cart`
                                    )
                                  }
                                  className="text-left rounded-xl bg-white border border-zinc-200 hover:border-orange-400 hover:bg-orange-50/50 transition p-3 shadow-2xs cursor-pointer disabled:opacity-50"
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <div className="text-xs font-bold text-zinc-900 truncate">
                                        {opt.index}. {opt.restaurant_name}
                                      </div>
                                      <div className="text-[11px] text-zinc-500 font-mono">
                                        {opt.restaurant_id} · ★ {opt.rating} · ~{opt.eta_minutes}m
                                      </div>
                                    </div>
                                    <span className="text-xs font-bold text-orange-600 shrink-0">
                                      ₹{opt.price}
                                    </span>
                                  </div>
                                  <div className="mt-1.5 flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <DietBadge vegType={opt.veg_type} jain={opt.jain_friendly} />
                                      <span className="text-xs font-medium text-zinc-700 truncate">
                                        {opt.dish_name}
                                      </span>
                                    </div>
                                    <span className="text-[10px] font-semibold text-orange-600 shrink-0">
                                      Select →
                                    </span>
                                  </div>
                                </button>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))}

                {streaming && (
                  <div className="flex justify-start">
                    <div className="max-w-[85%] rounded-2xl rounded-bl-sm px-4 py-3 bg-[#FAF8F5] border border-orange-200/80">
                      <ToolTracePanel traces={liveTraces} />
                      {liveDraft ? (
                        <MarkdownText content={liveDraft} />
                      ) : (
                        <div className="flex items-center gap-2 text-xs text-zinc-500">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-orange-500" />
                          {streamStatus || 'Thinking…'}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {pendingPreview && !streaming && (
                  <div className="flex items-center gap-2 pl-1">
                    <button
                      onClick={() =>
                        void sendMessage(
                          pendingPreview.requires_high_value_confirm
                            ? `confirm ₹${pendingPreview.total}`
                            : 'yes'
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-4 py-2 shadow-sm transition cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {pendingPreview.requires_high_value_confirm
                        ? `Confirm High-Value ₹${pendingPreview.total}`
                        : `Yes, place order (₹${pendingPreview.total})`}
                    </button>
                    <button
                      onClick={() => void sendMessage('make it two')}
                      className="inline-flex items-center gap-1 rounded-full bg-white border border-zinc-200 hover:border-orange-300 text-zinc-700 text-xs font-medium px-3 py-2 transition cursor-pointer"
                    >
                      Make it two
                    </button>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>

              {/* Input Bar */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendMessage();
                }}
                className="p-3.5 border-t border-zinc-100 bg-white flex items-center gap-2"
              >
                <button
                  type="button"
                  onClick={toggleVoiceInput}
                  title="Voice ordering"
                  className={`p-2.5 rounded-xl border transition cursor-pointer ${
                    listening
                      ? 'bg-rose-500 border-rose-500 text-white animate-pulse'
                      : 'border-zinc-200 text-zinc-600 hover:border-orange-300 hover:text-orange-600'
                  }`}
                >
                  {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                </button>
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  disabled={streaming || !user}
                  placeholder={
                    user
                      ? 'Try: "spicy veg under 300 in 30 min" or "bhai paneer biryani dikhao"…'
                      : 'Sign in first to start ordering…'
                  }
                  className="flex-1 rounded-xl border border-zinc-200 px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                />
                <button
                  type="submit"
                  disabled={!input.trim() || streaming || !user}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:bg-zinc-200 disabled:text-zinc-400 text-white font-semibold px-4 py-2.5 text-sm transition cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  <span className="hidden sm:inline">Send</span>
                </button>
              </form>
            </section>

            {/* Live Cart Column */}
            <aside className="lg:col-span-4 flex flex-col bg-white rounded-2xl border border-zinc-200 shadow-xs overflow-hidden">
              <div className="px-5 py-3.5 border-b border-zinc-100 flex items-center justify-between">
                <div className="flex items-center gap-2 font-bold text-sm text-zinc-900">
                  <ShoppingBag className="w-4 h-4 text-orange-500" />
                  Live Cart
                  {cart && cart.item_count > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 text-xs font-semibold">
                      {cart.item_count}
                    </span>
                  )}
                </div>
                {cart?.eta_minutes && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-500">
                    <Clock className="w-3.5 h-3.5 text-orange-500" />~{cart.eta_minutes} min
                  </span>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-5">
                {!cart || cart.items.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center text-zinc-400 py-10">
                    <ShoppingBag className="w-10 h-10 mb-2 opacity-30" />
                    <p className="text-sm font-medium text-zinc-500">Your cart is empty</p>
                    <p className="text-xs mt-1">Ask Genie or add dishes from Explore.</p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="text-xs font-semibold text-zinc-500 uppercase tracking-wider flex items-center gap-1.5">
                      <Store className="w-3.5 h-3.5 text-orange-500" />
                      {cart.restaurant_name} ({cart.restaurant_id})
                    </div>

                    <div className="space-y-3">
                      {cart.items.map((item) => (
                        <div key={item.dish_id} className="flex items-start justify-between gap-2 pb-3 border-b border-zinc-100 last:border-0">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <DietBadge vegType={item.veg_type} jain={item.jain_friendly} />
                              <span className="text-sm font-semibold text-zinc-900 truncate">{item.dish_name}</span>
                            </div>
                            <div className="text-xs text-zinc-500 mt-0.5 flex items-center gap-2">
                              <span>₹{item.unit_price}</span>
                              {item.spice_level > 0 && (
                                <span className="inline-flex items-center gap-0.5 text-orange-600">
                                  <Flame className="w-3 h-3" /> {item.spice_level}/5
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1.5 shrink-0">
                            <div className="flex items-center border border-zinc-200 rounded-lg overflow-hidden">
                              <button
                                onClick={() => void handleUpdateQty(item.dish_id, item.quantity - 1)}
                                className="px-2 py-1 hover:bg-zinc-100 text-zinc-600 cursor-pointer"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="px-2 text-xs font-semibold">{item.quantity}</span>
                              <button
                                onClick={() => void handleUpdateQty(item.dish_id, item.quantity + 1)}
                                className="px-2 py-1 hover:bg-zinc-100 text-zinc-600 cursor-pointer"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                            <span className="text-xs font-bold text-zinc-900">₹{item.line_total}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {cart && cart.items.length > 0 && (
                <div className="p-4 border-t border-zinc-100 bg-zinc-50/70 space-y-3">
                  <div className="space-y-1 text-xs text-zinc-600">
                    <div className="flex justify-between">
                      <span>Subtotal</span>
                      <span>₹{cart.subtotal}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Delivery fee</span>
                      <span>{cart.delivery_fee === 0 ? 'FREE' : `₹${cart.delivery_fee}`}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Taxes (5%)</span>
                      <span>₹{cart.taxes}</span>
                    </div>
                    <div className="flex justify-between text-sm font-bold text-zinc-900 pt-1.5 border-t border-zinc-200">
                      <span>Total</span>
                      <span>₹{cart.total}</span>
                    </div>
                  </div>

                  {cart.requires_high_value_confirm && (
                    <div className="rounded-xl bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-800 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
                      <span>High-value order (&gt;₹2,000). Explicit second confirmation required.</span>
                    </div>
                  )}

                  {cart.exceeds_budget && !cart.requires_high_value_confirm && (
                    <div className="rounded-xl bg-orange-50 border border-orange-200 p-2 text-[11px] text-orange-800">
                      Above your default budget of ₹{cart.user_budget}.
                    </div>
                  )}

                  {!pendingPreview ? (
                    <button
                      onClick={() => void handleCartPreview()}
                      className="w-full rounded-xl bg-zinc-900 hover:bg-zinc-800 text-white font-semibold py-2.5 text-sm transition cursor-pointer"
                    >
                      Preview Order (Get Confirmation ID)
                    </button>
                  ) : (
                    <div className="space-y-2">
                      <div className="text-[11px] font-mono text-zinc-500 text-center">
                        confirmation: <span className="text-orange-600 font-semibold">{pendingPreview.confirmation_id}</span>
                      </div>
                      <button
                        onClick={() => void handleCartPlaceOrder(pendingPreview.requires_high_value_confirm)}
                        className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2.5 text-sm transition cursor-pointer"
                      >
                        {pendingPreview.requires_high_value_confirm
                          ? `Confirm & Pay ₹${pendingPreview.total}`
                          : `Confirm & Place Order (₹${pendingPreview.total})`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </aside>
          </div>
        )}

        {/* Explore Restaurants & Menus */}
        {tab === 'explore' && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  value={exploreQuery}
                  onChange={(e) => setExploreQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && token && void refreshRestaurants(token)}
                  placeholder="Search restaurants or dishes (e.g. R007, biryani, dosa)…"
                  className="w-full rounded-xl border border-zinc-200 bg-white pl-10 pr-4 py-2.5 text-sm"
                />
              </div>
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {CUISINES.map((c) => (
                  <button
                    key={c}
                    onClick={() => {
                      setExploreCuisine(c);
                      if (token) void refreshRestaurants(token, exploreQuery, c);
                    }}
                    className={`px-3 py-2 rounded-xl text-xs font-medium whitespace-nowrap border transition cursor-pointer ${
                      exploreCuisine === c
                        ? 'bg-orange-500 border-orange-500 text-white'
                        : 'bg-white border-zinc-200 text-zinc-600 hover:border-orange-300'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>

            {selectedRest && (
              <div className="fixed inset-0 z-40 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4">
                <div className="w-full max-w-3xl rounded-2xl bg-white shadow-2xl border border-zinc-200 max-h-[85vh] flex flex-col overflow-hidden">
                  <div className="p-5 border-b border-zinc-100 flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-lg font-bold text-zinc-900">
                          {selectedRest.name}{' '}
                          <span className="font-mono text-xs text-zinc-400">{selectedRest.id}</span>
                        </h2>
                        {!selectedRest.is_open && (
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-zinc-200 text-zinc-700">
                            CLOSED
                          </span>
                        )}
                        {selectedRest.injection_detected && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
                            <ShieldAlert className="w-3 h-3" /> Prompt Injection Neutralized
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-zinc-500 mt-1">{selectedRest.description}</p>
                    </div>
                    <button onClick={() => setSelectedRest(null)} className="p-1.5 rounded-lg hover:bg-zinc-100 cursor-pointer">
                      <X className="w-5 h-5" />
                    </button>
                  </div>
                  <div className="px-5 py-2.5 bg-zinc-50 border-b border-zinc-100 flex items-center justify-between text-xs">
                    <span className="text-zinc-600">
                      {selectedRest.cuisine} · ⭐ {selectedRest.rating} · ~{selectedRest.estimated_eta_minutes} min ETA
                    </span>
                    <label className="flex items-center gap-1.5 cursor-pointer text-zinc-600">
                      <input type="checkbox" checked={showUnsafe} onChange={(e) => setShowUnsafe(e.target.checked)} />
                      Show blocked items
                    </label>
                  </div>
                  <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 md:grid-cols-2 gap-3">
                    {menuDishes
                      .filter((d) => showUnsafe || d.safe_for_user)
                      .map((d) => (
                        <div
                          key={d.id}
                          className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2 ${
                            d.safe_for_user
                              ? 'bg-white border-zinc-200'
                              : 'bg-rose-50/40 border-rose-200 opacity-80'
                          }`}
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <DietBadge vegType={d.veg_type} jain={d.jain_friendly} />
                                <span className="font-semibold text-sm text-zinc-900">{d.name}</span>
                              </div>
                              <span className="font-bold text-sm text-zinc-900">₹{d.price}</span>
                            </div>
                            <div className="text-[11px] text-zinc-500 mt-1 flex items-center gap-2 flex-wrap">
                              <span className="font-mono">{d.id}</span>
                              <span>· ~{d.eta_minutes} min</span>
                              {d.spice_level > 0 && <span>· 🌶 {d.spice_level}/5</span>}
                              {d.allergens.length > 0 && (
                                <span className="text-rose-600">· allergens: {d.allergens.join(', ')}</span>
                              )}
                            </div>
                            {!d.safe_for_user && d.blocked_reasons && (
                              <div className="text-[11px] text-rose-700 mt-1.5 font-medium">
                                ⛔ {d.blocked_reasons[0]}
                              </div>
                            )}
                          </div>
                          <button
                            onClick={() => void handleAddDish(d.id)}
                            className={`self-end text-xs font-semibold px-3 py-1.5 rounded-lg transition cursor-pointer ${
                              d.safe_for_user && selectedRest.is_open
                                ? 'bg-orange-500 hover:bg-orange-600 text-white'
                                : 'bg-zinc-200 text-zinc-600 hover:bg-zinc-300'
                            }`}
                          >
                            {d.safe_for_user && selectedRest.is_open ? 'Add to Cart' : 'Test Guardrail'}
                          </button>
                        </div>
                      ))}
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {restaurants.map((r) => (
                <button
                  key={r.id}
                  onClick={() => void handleOpenMenu(r)}
                  className="text-left rounded-2xl bg-white border border-zinc-200 hover:border-orange-300 hover:shadow-md transition p-4 space-y-2 cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-zinc-900">{r.name}</div>
                      <div className="text-xs text-zinc-500">
                        {r.cuisine} · {r.city} · <span className="font-mono">{r.id}</span>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-bold">
                      ★ {r.rating}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-500 line-clamp-2">{r.description}</p>
                  <div className="flex items-center justify-between pt-1 text-xs">
                    <span className="text-zinc-500">~{r.estimated_eta_minutes} min · {r.distance_km} km</span>
                    <div className="flex items-center gap-1.5">
                      {r.injection_detected && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold text-[10px]">
                          SHIELDED
                        </span>
                      )}
                      {!r.is_open && (
                        <span className="px-1.5 py-0.5 rounded bg-zinc-200 text-zinc-700 font-semibold text-[10px]">
                          CLOSED
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Orders Lifecycle Tab (G3 SSE) */}
        {tab === 'orders' && (
          <div className="space-y-4 max-w-4xl mx-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-zinc-900 flex items-center gap-2">
                Live Orders
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                  SSE live updates
                </span>
              </h2>
              {token && (
                <button
                  onClick={() => void refreshOrders(token)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 hover:text-zinc-900 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Refresh
                </button>
              )}
            </div>

            {orders.length === 0 ? (
              <div className="rounded-2xl bg-white border border-zinc-200 p-12 text-center text-zinc-500">
                <History className="w-10 h-10 mx-auto mb-2 opacity-30" />
                <p className="font-medium">No orders yet</p>
                <p className="text-xs mt-1">Place your first order via Genie Chat to watch the live lifecycle simulator.</p>
              </div>
            ) : (
              orders.map((order) => {
                const idx = LIFECYCLE.indexOf(order.status as (typeof LIFECYCLE)[number]);
                const isCancelled = order.status === 'CANCELLED';
                return (
                  <div key={order.id} className="rounded-2xl bg-white border border-zinc-200 p-5 space-y-4 shadow-xs">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-sm text-zinc-900">{order.id}</span>
                          <span
                            className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                              isCancelled
                                ? 'bg-rose-100 text-rose-700'
                                : order.status === 'DELIVERED'
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : 'bg-orange-100 text-orange-700'
                            }`}
                          >
                            {order.status}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-500 mt-1">
                          {order.restaurant_name} · ₹{order.total} · To: {order.delivery_address}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {!isCancelled && order.status !== 'DELIVERED' && (
                          <button
                            onClick={() => void handleAdvanceOrder(order.id)}
                            className="text-xs font-medium px-3 py-1.5 rounded-lg border border-orange-200 bg-orange-50 text-orange-700 hover:bg-orange-100 cursor-pointer"
                          >
                            Advance Status →
                          </button>
                        )}
                        {order.can_cancel && (
                          <button
                            onClick={() => void handleCancelOrder(order.id)}
                            className="text-xs font-medium px-3 py-1.5 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 cursor-pointer"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>

                    {!isCancelled && (
                      <div className="grid grid-cols-5 gap-1.5">
                        {LIFECYCLE.map((step, sIdx) => {
                          const done = sIdx <= idx;
                          return (
                            <div key={step} className="space-y-1">
                              <div className={`h-2 rounded-full transition-all ${done ? 'bg-orange-500' : 'bg-zinc-200'}`} />
                              <div className={`text-[10px] font-semibold truncate ${done ? 'text-orange-700' : 'text-zinc-400'}`}>
                                {step.replace(/_/g, ' ')}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="text-xs text-zinc-600 border-t border-zinc-100 pt-3 flex flex-wrap gap-3">
                      {order.items.map((it) => (
                        <span key={it.dish_id} className="px-2 py-1 rounded-lg bg-zinc-50 border border-zinc-200">
                          {it.quantity}× {it.dish_name} (₹{it.line_total})
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Group Orders Tab (Bonus) */}
        {tab === 'group' && (
          <div className="max-w-3xl mx-auto space-y-5">
            <div className="rounded-2xl bg-white border border-zinc-200 p-6 space-y-4 shadow-xs">
              <div className="flex items-center gap-2.5">
                <Users className="w-5 h-5 text-orange-500" />
                <h2 className="text-lg font-bold text-zinc-900">Group Orders</h2>
              </div>
              <p className="text-sm text-zinc-500">
                Share a link so friends can add dishes to one cart — Twiggy automatically merges everyone&apos;s dietary &amp; allergen guardrails.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex gap-2">
                  <input
                    value={groupTitle}
                    onChange={(e) => setGroupTitle(e.target.value)}
                    placeholder="e.g. Friday Office Lunch"
                    className="flex-1 rounded-xl border border-zinc-200 px-3 py-2 text-sm"
                  />
                  <button
                    onClick={() => void handleCreateGroup()}
                    disabled={!user}
                    className="rounded-xl bg-orange-500 hover:bg-orange-600 disabled:bg-zinc-200 text-white font-semibold px-4 py-2 text-sm cursor-pointer"
                  >
                    Create
                  </button>
                </div>
                <div className="flex gap-2">
                  <input
                    value={groupCodeInput}
                    onChange={(e) => setGroupCodeInput(e.target.value.toUpperCase())}
                    placeholder="Join code (e.g. A1B2C3)"
                    className="flex-1 rounded-xl border border-zinc-200 px-3 py-2 text-sm font-mono uppercase"
                  />
                  <button
                    onClick={() => void handleLoadGroup()}
                    className="rounded-xl bg-zinc-900 hover:bg-zinc-800 text-white font-semibold px-4 py-2 text-sm cursor-pointer"
                  >
                    Join
                  </button>
                </div>
              </div>
            </div>

            {groupCart && (
              <div className="rounded-2xl bg-white border border-zinc-200 p-6 space-y-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-bold text-zinc-900">
                      {groupCart.title} <span className="font-mono text-orange-600">#{groupCart.code}</span>
                    </h3>
                    <div className="text-xs text-zinc-500 mt-0.5">
                      Combined diet: <strong className="uppercase">{groupCart.combined_diet}</strong> · Allergens avoided:{' '}
                      <strong>{groupCart.combined_allergens.join(', ') || 'none'}</strong>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      const url = `${window.location.origin}/group/${groupCart.code}`;
                      navigator.clipboard?.writeText(url);
                      showToast('ok', `Copied share link: ${url}`);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" /> Copy Share Link
                  </button>
                </div>

                <form onSubmit={handleAddGroupItem} className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-2 border-t border-zinc-100">
                  <input
                    required
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    placeholder="Your name"
                    className="rounded-xl border border-zinc-200 px-3 py-2 text-sm"
                  />
                  <input
                    required
                    value={guestDishId}
                    onChange={(e) => setGuestDishId(e.target.value)}
                    placeholder="Dish ID (D0001)"
                    className="rounded-xl border border-zinc-200 px-3 py-2 text-sm font-mono uppercase"
                  />
                  <select
                    value={guestAllergens[0] || ''}
                    onChange={(e) => setGuestAllergens(e.target.value ? [e.target.value] : [])}
                    className="rounded-xl border border-zinc-200 px-3 py-2 text-sm bg-white"
                  >
                    <option value="">No extra allergen</option>
                    {ALLERGENS.map((a) => (
                      <option key={a} value={a}>
                        Allergic: {a}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-4 py-2 text-sm cursor-pointer"
                  >
                    Add Item
                  </button>
                </form>

                {groupCart.items.length > 0 && (
                  <div className="space-y-2 border-t border-zinc-100 pt-3">
                    {groupCart.items.map((it) => (
                      <div key={it.id} className="flex items-center justify-between text-sm">
                        <span>
                          <strong className="text-orange-600">{it.participant_name}</strong> added {it.quantity}×{' '}
                          {it.dish_name} <span className="text-xs text-zinc-400">({it.dish_id})</span>
                        </span>
                        <span className="font-semibold">₹{it.unit_price * it.quantity}</span>
                      </div>
                    ))}
                    <div className="flex items-center justify-between pt-3 border-t border-zinc-100">
                      <span className="font-bold">Group Total: ₹{groupCart.total}</span>
                      {user && user.id === groupCart.host_user_id && (
                        <button
                          onClick={() => void handleImportGroup()}
                          className="rounded-xl bg-zinc-900 hover:bg-zinc-800 text-white font-semibold px-4 py-2 text-xs cursor-pointer"
                        >
                          Pull into My Cart &amp; Preview
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        user={user}
        token={token}
        onAuth={handleAuth}
        onLogout={handleLogout}
      />
    </div>
  );
}
