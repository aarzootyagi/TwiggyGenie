'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { isRetryOfLastUserMessage } from '@/lib/chat-retry';
import {
  catalogueDisplayName,
  menuCardFromResult,
  mergeMenuCard,
  type CardGroup,
  type CardRestaurant,
} from '@/lib/catalogue-cards';
import { applyRestaurantStreamEvent, extractRestaurantCardPayload } from '@/lib/restaurant-results';

type Profile = {
  name: string;
  email: string;
  diet: string;
  allergens: string[];
  cityName: string;
  defaultBudgetPaise: number;
  maxSpiceLevel: number | null;
};
type CartItem = {
  dishId: string;
  dishName: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
};
type Cart = {
  items: CartItem[];
  totalPaise: number;
  subtotalPaise?: number;
  etaMinutes?: number;
  budgetCapPaise?: number;
};
type Preview = {
  previewId: string;
  totalPaise: number;
  etaMinutes: number;
  expiresAt: string;
  requiresHighValueApproval: boolean;
  highValueApprovedAt?: string | null;
  snapshot?: {
    restaurant?: CardRestaurant;
    items?: Array<{ name: string; quantity: number; lineTotalPaise: number }>;
  };
};
type ChatMessage = { role: 'assistant' | 'user'; text: string; cards?: CardGroup[] };
type ToolEvent = { id: string; name: string; status: 'running' | 'done' | 'failed' };
type Order = {
  id: string;
  status: string;
  totalPaise: number;
  placedAt: string;
  statusEvents?: Array<{ toStatus: string; occurredAt: string }>;
};
type Account = { profile: Profile; addresses?: unknown[] };
type StreamEvent = Record<string, unknown> & { type: string };

const cities = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'];
const diets = ['veg', 'jain', 'eggetarian', 'nonveg'];
const money = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

async function requestJson(path: string, init?: RequestInit) {
  const response = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
    cache: 'no-store',
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const error = body.error;
    const message =
      typeof error === 'string'
        ? error
        : typeof error === 'object' && error !== null && 'message' in error
          ? String((error as { message: unknown }).message)
          : 'That request could not be completed.';
    throw new Error(message);
  }
  return body;
}

export default function GenieApp() {
  const [account, setAccount] = useState<Account | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('signup');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [message, setMessage] = useState('');
  const [conversationId, setConversationId] = useState('');
  const [tools, setTools] = useState<ToolEvent[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [approved, setApproved] = useState(false);
  const [orders, setOrders] = useState<Order[]>([]);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileDraft, setProfileDraft] = useState({
    name: '',
    city: '',
    budget: 500,
    diet: 'veg',
    allergens: '',
    maxSpiceLevel: '',
  });
  const feedRef = useRef<HTMLDivElement>(null);
  const activityCounter = useRef(0);
  const failedMessageRef = useRef<string | null>(null);
  const profileTriggerRef = useRef<HTMLButtonElement>(null);
  const profileDialogRef = useRef<HTMLElement>(null);

  const refreshCart = useCallback(async () => {
    try {
      const next = await requestJson('/api/genie/action', {
        method: 'POST',
        body: JSON.stringify({ tool: 'view_cart', arguments: {} }),
      });
      setCart(next as unknown as Cart);
    } catch {
      setCart(null);
    }
  }, []);
  const refreshOrders = useCallback(async () => {
    try {
      const result = await requestJson('/api/backend/api/orders');
      setOrders(Array.isArray(result.orders) ? (result.orders as Order[]) : []);
    } catch {
      setOrders([]);
    }
  }, []);
  const loadAccount = useCallback(async () => {
    try {
      const result = await requestJson('/api/session');
      if (result.profile) {
        const loaded = result as unknown as Account;
        setAccount(loaded);
        setProfileDraft({
          name: loaded.profile.name,
          city: loaded.profile.cityName,
          budget: Math.round(loaded.profile.defaultBudgetPaise / 100),
          diet: loaded.profile.diet.toLowerCase(),
          allergens: loaded.profile.allergens.join(', '),
          maxSpiceLevel:
            loaded.profile.maxSpiceLevel == null ? '' : String(loaded.profile.maxSpiceLevel),
        });
      }
    } catch {
      setAccount(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void Promise.resolve().then(loadAccount);
  }, [loadAccount]);
  useEffect(() => {
    if (!profileOpen) return;
    const dialog = profileDialogRef.current;
    const trigger = profileTriggerRef.current;
    const focusable = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.getAttribute('aria-hidden') !== 'true');
    focusable()[0]?.focus();
    function keepFocusInside(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setProfileOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', keepFocusInside);
    return () => {
      document.removeEventListener('keydown', keepFocusInside);
      trigger?.focus();
    };
  }, [profileOpen]);
  useEffect(() => {
    if (account) {
      void Promise.resolve().then(refreshCart);
      void Promise.resolve().then(refreshOrders);
    }
  }, [account, refreshCart, refreshOrders]);
  useEffect(() => {
    if (!account) return;
    const interval = window.setInterval(() => void refreshOrders(), 15_000);
    return () => window.clearInterval(interval);
  }, [account, refreshOrders]);
  useEffect(() => {
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, [messages, tools]);

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    const payload: Record<string, unknown> = {
      email: String(form.get('email') ?? ''),
      password: String(form.get('password') ?? ''),
    };
    if (authMode === 'signup') {
      payload.name = String(form.get('name') ?? '');
      payload.diet = String(form.get('diet') ?? 'veg');
      payload.city = String(form.get('city') ?? 'Bengaluru');
      payload.budget = Number(form.get('budget') ?? 500);
      payload.allergens = String(form.get('allergens') ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
    }
    try {
      await requestJson(`/api/backend/api/auth/${authMode}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      await loadAccount();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sign in failed.');
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await requestJson('/api/backend/api/auth/logout', { method: 'POST', body: '{}' }).catch(
      () => undefined,
    );
    setAccount(null);
    setMessages([]);
    setCart(null);
    setPreview(null);
  }

  async function sendChat(raw = message) {
    const text = raw.trim();
    if (!text || busy) return;
    setMessage('');
    setError('');
    setBusy(true);
    setPreview(null);
    setApproved(false);
    const retryingFailedRequest = failedMessageRef.current === text;
    setMessages((current) => {
      if (retryingFailedRequest) {
        const base = current.at(-1)?.role === 'assistant' ? current.slice(0, -1) : current;
        return [...base, { role: 'assistant', text: '' }];
      }
      return isRetryOfLastUserMessage(current, text)
        ? [...current, { role: 'assistant', text: '' }]
        : [...current, { role: 'user', text }, { role: 'assistant', text: '' }];
    });
    const activityId = `${activityCounter.current++}`;
    setTools([]);
    try {
      const response = await fetch('/api/genie/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: text, ...(conversationId ? { conversationId } : {}) }),
      });
      if (!response.ok || !response.body) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? 'Genie could not start this conversation.');
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';
        for (const chunk of chunks) {
          const line = chunk.split('\n').find((item) => item.startsWith('data: '));
          if (!line) continue;
          const event = JSON.parse(line.slice(6)) as StreamEvent;
          if (event.type === 'tool' && typeof event.name === 'string') {
            const status =
              event.status === 'running'
                ? 'running'
                : event.status === 'failed'
                  ? 'failed'
                  : 'done';
            setTools((current) => {
              const index = current.findIndex(
                (tool) => tool.name === event.name && tool.status === 'running',
              );
              if (status !== 'running' && index >= 0) {
                const updated = [...current];
                updated[index] = { ...updated[index]!, status };
                return updated;
              }
              return [
                ...current,
                { id: `${activityId}-${current.length}`, name: event.name as string, status },
              ];
            });
          }
          if (event.type === 'conversation' && typeof event.id === 'string')
            setConversationId(event.id);
          if (event.type === 'delta' && typeof event.text === 'string') {
            setMessages((current) =>
              current.map((item, index) =>
                index === current.length - 1 ? applyRestaurantStreamEvent(item, event) : item,
              ),
            );
          }
          if (event.type === 'results') {
            const payload = extractRestaurantCardPayload<CardGroup>(event);
            const groups = (payload?.groups ?? []).map((group) => ({
              ...group,
              ...(payload?.limits === undefined
                ? {}
                : { limits: payload.limits as CardGroup['limits'] }),
            }));
            setMessages((current) =>
              current.map((item, index) =>
                index === current.length - 1
                  ? applyRestaurantStreamEvent(item, { ...event, cards: groups })
                  : item,
              ),
            );
          }
          if (
            event.type === 'final' ||
            event.type === 'message' ||
            event.type === 'final_message' ||
            event.type === 'assistant_message'
          ) {
            setMessages((current) =>
              current.map((item, index) =>
                index === current.length - 1 ? applyRestaurantStreamEvent(item, event) : item,
              ),
            );
          }
          if (event.type === 'cart') setCart(event.cart as Cart);
          if (event.type === 'preview') setPreview(event.preview as Preview);
          if (event.type === 'error' && typeof event.message === 'string')
            throw new Error(event.message);
        }
      }
      await Promise.all([refreshCart(), refreshOrders()]);
      failedMessageRef.current = null;
    } catch (cause) {
      failedMessageRef.current = text;
      setError(cause instanceof Error ? cause.message : 'Genie could not complete that request.');
      setMessages((current) => (current.at(-1)?.text ? current : current.slice(0, -1)));
    } finally {
      setBusy(false);
    }
  }

  async function cartAction(dishId: string, quantity: number, limits?: CardGroup['limits']) {
    setBusy(true);
    setError('');
    setPreview(null);
    setApproved(false);
    try {
      const next = await requestJson('/api/genie/action', {
        method: 'POST',
        body: JSON.stringify({
          tool: 'add_to_cart',
          arguments: {
            dishId,
            quantity,
            ...(limits?.maxBudgetRupees ? { maxBudgetRupees: limits.maxBudgetRupees } : {}),
            ...(limits?.maxEtaMinutes ? { maxEtaMinutes: limits.maxEtaMinutes } : {}),
            ...(limits?.minSpiceLevel !== undefined ? { minSpiceLevel: limits.minSpiceLevel } : {}),
          },
          ...(conversationId ? { conversationId } : {}),
        }),
      });
      setCart(next as unknown as Cart);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Cart update failed.');
    } finally {
      setBusy(false);
    }
  }

  async function openMenu(restaurantId: string, limits?: CardGroup['limits']) {
    setBusy(true);
    setError('');
    try {
      const result = await requestJson('/api/genie/action', {
        method: 'POST',
        body: JSON.stringify({
          tool: 'get_menu',
          arguments: {
            restaurantId,
            limit: 50,
            ...(limits?.maxBudgetRupees !== undefined
              ? { maxDishPriceRupees: limits.maxBudgetRupees }
              : {}),
            ...(limits?.maxEtaMinutes !== undefined ? { maxEtaMinutes: limits.maxEtaMinutes } : {}),
            ...(limits?.minSpiceLevel !== undefined ? { minSpiceLevel: limits.minSpiceLevel } : {}),
            ...(limits?.ignoreBudget === true ? { ignoreBudget: true } : {}),
          },
        }),
      });
      const menuCard = menuCardFromResult(result, limits);
      if (!menuCard) throw new Error('The restaurant menu could not be displayed.');
      setMessages((current) =>
        current.map((item) =>
          item.cards?.some((card) => card.restaurant.id === restaurantId)
            ? { ...item, cards: mergeMenuCard(item.cards, menuCard) }
            : item,
        ),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load this restaurant menu.');
    } finally {
      setBusy(false);
    }
  }

  async function confirmOrder(step: 'approve' | 'place') {
    if (!conversationId || busy) {
      setError('Create a fresh preview before confirming.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await requestJson('/api/genie/confirm', {
        method: 'POST',
        body: JSON.stringify({ conversationId, step }),
      });
      if (step === 'approve') {
        setApproved(true);
      } else {
        setPreview(null);
        setApproved(false);
        setMessages((current) => [
          ...current,
          {
            role: 'assistant',
            text: 'Your order was placed successfully. The live status timeline is updated in the order panel.',
          },
        ]);
        await Promise.all([refreshOrders(), refreshCart()]);
      }
      void result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Order confirmation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function cancelOrder(orderId: string) {
    setBusy(true);
    setError('');
    try {
      await requestJson('/api/genie/action', {
        method: 'POST',
        body: JSON.stringify({ tool: 'cancel_order', arguments: { orderId } }),
      });
      await refreshOrders();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Order cancellation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProfileSaving(true);
    setError('');
    try {
      await requestJson('/api/backend/api/me/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          name: profileDraft.name,
          city: profileDraft.city,
          budget: Number(profileDraft.budget),
          diet: profileDraft.diet,
          allergens: profileDraft.allergens
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean),
          ...(profileDraft.maxSpiceLevel === ''
            ? {}
            : { maxSpiceLevel: Number(profileDraft.maxSpiceLevel) }),
        }),
      });
      setProfileOpen(false);
      await loadAccount();
      await refreshCart();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Profile update failed.');
    } finally {
      setProfileSaving(false);
    }
  }

  const activeOrder = useMemo(
    () => orders.find((order) => !['DELIVERED', 'CANCELLED'].includes(order.status)),
    [orders],
  );

  if (loading) {
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <div className="brand-mark">tg</div>
          <p className="muted" role="status" aria-live="polite">
            Loading your secure session…
          </p>
        </div>
      </main>
    );
  }

  if (!account) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="brand-lockup">
            <span className="brand-mark">tg</span>
            <span>
              twiggy<span className="brand-light">genie</span>
            </span>
          </div>
          <div className="eyebrow">A little more delicious</div>
          <h1>
            {authMode === 'signup' ? 'Your next favourite meal starts here.' : 'Welcome back.'}
          </h1>
          <p className="muted">
            Tell Genie what you’re craving. Your diet, allergies, budget, and city stay protected by
            the server.
          </p>
          <div className="mode-toggle" role="tablist" aria-label="Account access">
            <button
              type="button"
              className={authMode === 'signup' ? 'selected' : ''}
              onClick={() => {
                setAuthMode('signup');
                setPasswordVisible(false);
              }}
            >
              Create account
            </button>
            <button
              type="button"
              className={authMode === 'login' ? 'selected' : ''}
              onClick={() => {
                setAuthMode('login');
                setPasswordVisible(false);
              }}
            >
              Sign in
            </button>
          </div>
          <form className="auth-form" onSubmit={submitAuth}>
            {authMode === 'signup' && (
              <label>
                Your name
                <input name="name" required maxLength={100} autoComplete="name" />
              </label>
            )}
            <label>
              Email
              <input name="email" type="email" required autoComplete="email" />
            </label>
            <label htmlFor="auth-password">Password</label>
            <div className="password-input-wrap">
              <input
                id="auth-password"
                name="password"
                type={passwordVisible ? 'text' : 'password'}
                required
                minLength={authMode === 'signup' ? 12 : 1}
                autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
              />
              <button
                className="password-visibility-toggle"
                type="button"
                aria-label={passwordVisible ? 'Hide password' : 'Show password'}
                aria-pressed={passwordVisible}
                onClick={() => setPasswordVisible((visible) => !visible)}
              >
                <svg
                  aria-hidden="true"
                  focusable="false"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z" />
                  <circle cx="12" cy="12" r="2.5" />
                  {!passwordVisible && <path d="m4 4 16 16" />}
                </svg>
              </button>
            </div>
            {authMode === 'signup' && (
              <>
                <div className="form-row">
                  <label>
                    Diet
                    <select name="diet" defaultValue="veg">
                      {diets.map((diet) => (
                        <option key={diet} value={diet}>
                          {diet[0]!.toUpperCase() + diet.slice(1)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    City
                    <select name="city" defaultValue="Bengaluru">
                      {cities.map((city) => (
                        <option key={city}>{city}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="form-row">
                  <label>
                    Budget (₹)
                    <input
                      name="budget"
                      type="number"
                      min="1"
                      max="10000000"
                      defaultValue="500"
                      required
                    />
                  </label>
                  <label>
                    Allergies
                    <input name="allergens" placeholder="Peanuts, sesame" />
                  </label>
                </div>
              </>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button className="primary-button full-button" disabled={busy}>
              {busy
                ? 'One moment…'
                : authMode === 'signup'
                  ? 'Create my account'
                  : 'Sign in securely'}{' '}
              <span aria-hidden="true">↗</span>
            </button>
          </form>
          <p className="fine-print">
            By continuing, you agree to let Genie use your saved preferences to filter orderable
            dishes.
          </p>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup">
          <span className="brand-mark">tg</span>
          <span>
            twiggy<span className="brand-light">genie</span>
          </span>
        </div>
        <button
          className="new-chat"
          onClick={() => {
            setConversationId('');
            setMessages([]);
            setPreview(null);
            setTools([]);
          }}
        >
          ＋ <span>New conversation</span>
        </button>
        <div className="side-label">YOUR PROFILE</div>
        <div className="profile-summary">
          <div className="avatar">{account.profile.name.slice(0, 1).toUpperCase()}</div>
          <div>
            <b>{account.profile.name}</b>
            <span>
              {account.profile.cityName} · {account.profile.diet}
            </span>
          </div>
        </div>
        <div className="constraint-pills">
          <span>Budget {money(account.profile.defaultBudgetPaise)}</span>
          {account.profile.allergens.slice(0, 2).map((item) => (
            <span key={item}>No {item}</span>
          ))}
        </div>
        <button className="sidebar-link" onClick={() => setProfileOpen(true)}>
          ⚙ Manage profile
        </button>
        <section className="sidebar-order-tracking" aria-label="Order tracking">
          <div className="side-label order-label">ORDER TRACKING</div>
          {activeOrder ? (
            <div className="order-mini">
              <span className="status-dot" />
              <div>
                <b>{activeOrder.status.replaceAll('_', ' ')}</b>
                <span>
                  {money(activeOrder.totalPaise)} · {activeOrder.id.slice(0, 8)}
                </span>
              </div>
            </div>
          ) : (
            <p className="empty-note">Your next meal will show up here.</p>
          )}
          {orders
            .filter((order) =>
              ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'].includes(order.status),
            )
            .map((order) => (
              <div className="order-timeline" key={order.id}>
                <div className="timeline-head">
                  <span>Order timeline</span>
                  <span>{order.status}</span>
                </div>
                {['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'].map(
                  (status) => (
                    <div
                      className={`timeline-step ${order.statusEvents?.some((event) => event.toStatus === status) ? 'reached' : ''}`}
                      key={status}
                    >
                      <i />
                      {status.replaceAll('_', ' ')}
                    </div>
                  ),
                )}
              </div>
            ))}
        </section>
        <div className="sidebar-bottom">
          <span>Made for your cravings.</span>
          <button onClick={logout}>Sign out</button>
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <span className="live-dot" /> YOUR FOOD, FIGURED OUT
          </div>
          <div className="top-actions">
            <button
              ref={profileTriggerRef}
              onClick={() => setProfileOpen(true)}
              aria-label={`Open profile for ${account.profile.name}`}
            >
              ☻ <span>{account.profile.name}</span>
            </button>
          </div>
        </header>
        <div className="chat-layout">
          <section className="chat-column">
            <div className="chat-heading">
              <div>
                <div className="eyebrow">Your personal food companion</div>
                <h1>
                  What sounds <em>good</em> today?
                </h1>
                <p>Tell me what you’re craving. I’ll keep your preferences in mind.</p>
              </div>
              <div className="genie-orb" aria-hidden="true">
                <span>✳</span>
              </div>
            </div>
            <div className="suggestions" aria-label="Suggested requests">
              {[
                'Spicy South Indian under ₹300',
                'Show me veg biryani',
                'Find something in 30 minutes',
              ].map((item) => (
                <button key={item} disabled={busy} onClick={() => void sendChat(item)}>
                  {item}
                  <span>↗</span>
                </button>
              ))}
            </div>
            <div
              className="conversation-feed"
              ref={feedRef}
              aria-live="polite"
              aria-label="Genie conversation"
            >
              {messages.length === 0 && (
                <div className="welcome-card">
                  <span className="welcome-icon">✳</span>
                  <div>
                    <b>Hey {account.profile.name.split(' ')[0]}, what are we in the mood for?</b>
                    <p>
                      Try “show me a spicy South Indian dish under ₹300” or ask me to check your
                      cart.
                    </p>
                  </div>
                </div>
              )}
              {messages.map((item, index) => (
                <article className={`message-row ${item.role}`} key={`${index}-${item.role}`}>
                  {item.role === 'assistant' && <div className="assistant-avatar">✳</div>}
                  <div className="message-body">
                    {item.text && <div className={`message-bubble ${item.role}`}>{item.text}</div>}
                    {item.cards?.map((group) => (
                      <div className="restaurant-card" key={group.restaurant.id}>
                        <div className="restaurant-heading">
                          <div className="restaurant-monogram">
                            {catalogueDisplayName(group.restaurant.name).slice(0, 1)}
                          </div>
                          <div>
                            <b>{catalogueDisplayName(group.restaurant.name)}</b>
                            <span>
                              {group.restaurant.cuisine} · {group.restaurant.cityName}
                            </span>
                          </div>
                          <span className="rating">★ {group.restaurant.rating?.toFixed(1)}</span>
                        </div>
                        {!group.menuLoaded && (
                          <div className="restaurant-card-action">
                            <span>
                              {group.restaurant.matchingDishCount === undefined
                                ? 'Eligible menu items available'
                                : `${group.restaurant.matchingDishCount} eligible menu items`}
                              {group.restaurant.etaMinutes === undefined
                                ? ''
                                : ` · ${group.restaurant.etaMinutes} min estimated`}
                            </span>
                            <button
                              disabled={busy || !group.restaurant.isOpen}
                              onClick={() => void openMenu(group.restaurant.id, group.limits)}
                            >
                              {group.restaurant.isOpen ? 'View menu' : 'Closed'}
                            </button>
                          </div>
                        )}
                        {group.menuLoaded && group.dishes.length === 0 && (
                          <p className="empty-menu">No eligible dishes are currently available.</p>
                        )}
                        {group.dishes.slice(0, 50).map((dish) => (
                          <div className="dish-row" key={dish.id}>
                            <div className="dish-icon">{dish.vegType === 'veg' ? '◉' : '◌'}</div>
                            <div className="dish-copy">
                              <b>{dish.name}</b>
                              <span>
                                {dish.jainFriendly ? 'Jain-friendly · ' : ''}Spice {dish.spiceLevel}
                                /5 · ETA {dish.etaMinutes} min
                              </span>
                              <small>
                                {dish.allergenDataStatus === 'UNKNOWN'
                                  ? 'Allergen data unknown'
                                  : dish.allergens.length
                                    ? `Contains ${dish.allergens.join(', ')}`
                                    : 'No declared allergens'}
                              </small>
                            </div>
                            <div className="dish-buy">
                              <b>{money(dish.pricePaise)}</b>
                              <button
                                disabled={busy || !group.restaurant.isOpen}
                                onClick={() =>
                                  void cartAction(
                                    dish.id,
                                    (cart?.items.find((item) => item.dishId === dish.id)
                                      ?.quantity ?? 0) + 1,
                                    group.limits,
                                  )
                                }
                              >
                                {group.restaurant.isOpen ? 'Add +' : 'Closed'}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </article>
              ))}
              {tools.length > 0 && (
                <div className="tool-trace" aria-label="MCP tool activity">
                  {tools.map((tool) => (
                    <span className="tool-chip" key={tool.id}>
                      <i className={tool.status} />
                      {tool.name.replaceAll('_', ' ')}
                      {tool.status === 'running' ? '…' : ' ✓'}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {preview && (
              <div className="preview-card" role="region" aria-label="Order preview">
                <div className="preview-header">
                  <div>
                    <span className="eyebrow">ORDER PREVIEW</span>
                    <h2>One last look.</h2>
                  </div>
                  <button
                    className="icon-button"
                    onClick={() => setPreview(null)}
                    aria-label="Close preview"
                  >
                    ×
                  </button>
                </div>
                <div className="preview-summary">
                  <div>
                    <span>Order total</span>
                    <b>{money(preview.totalPaise)}</b>
                  </div>
                  <div>
                    <span>Estimated arrival</span>
                    <b>{preview.etaMinutes} min</b>
                  </div>
                  <div>
                    <span>Preview expires</span>
                    <b>
                      {new Date(preview.expiresAt).toLocaleTimeString([], {
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </b>
                  </div>
                </div>
                <p className="preview-safety">
                  Your order is checked against current menu availability, profile, budget, and
                  delivery estimate. Nothing has been placed.
                </p>
                {preview.snapshot?.restaurant && (
                  <div className="preview-restaurant">
                    <b>{catalogueDisplayName(preview.snapshot.restaurant.name)}</b>
                    <span>
                      {preview.snapshot.restaurant.cuisine} · {preview.snapshot.restaurant.cityName}
                    </span>
                  </div>
                )}
                {preview.snapshot?.items?.map((item, index) => (
                  <div className="preview-item" key={`${item.name}-${index}`}>
                    <span>
                      {item.quantity} × {catalogueDisplayName(item.name)}
                    </span>
                    <b>{money(item.lineTotalPaise)}</b>
                  </div>
                ))}
                <div className="preview-actions">
                  {preview.requiresHighValueApproval && !approved && (
                    <button
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => void confirmOrder('approve')}
                    >
                      Approve high-value order · {money(preview.totalPaise)}
                    </button>
                  )}
                  <button
                    className="primary-button"
                    disabled={busy || (preview.requiresHighValueApproval && !approved)}
                    onClick={() => void confirmOrder('place')}
                  >
                    {busy ? 'Confirming…' : 'Confirm and place order'} <span>↗</span>
                  </button>
                  <button
                    className="text-button"
                    onClick={() => {
                      setPreview(null);
                      setApproved(false);
                    }}
                  >
                    Go back and edit cart
                  </button>
                </div>
              </div>
            )}
            {error && (
              <div className="inline-error" role="alert">
                <span>!</span>
                {error}
                <button onClick={() => setError('')}>Dismiss</button>
              </div>
            )}
            <form
              className="composer"
              onSubmit={(event) => {
                event.preventDefault();
                void sendChat();
              }}
            >
              <label className="sr-only" htmlFor="chat-message">
                Message Genie
              </label>
              <textarea
                id="chat-message"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void sendChat();
                  }
                }}
                placeholder="Tell Genie what you’re craving…"
                rows={1}
                disabled={busy}
              />
              <span className="composer-hint">Enter to send · Shift + Enter for a new line</span>
              <button
                className="send-button"
                disabled={busy || !message.trim()}
                aria-label="Send message"
              >
                {busy ? <span className="spinner" /> : '↑'}
              </button>
            </form>
            <p className="trust-note">
              Genie never places an order without your confirmation. Dietary and allergy checks are
              enforced by the ordering service.
            </p>
          </section>

          <aside className="cart-panel">
            <div className="cart-top">
              <div>
                <span className="eyebrow">YOUR ORDER</span>
                <h2>
                  Cart <span>{cart?.items.length ?? 0}</span>
                </h2>
              </div>
              <button
                className="icon-button"
                onClick={() => void refreshCart()}
                aria-label="Refresh cart"
              >
                ↻
              </button>
            </div>
            {cart?.items.length ? (
              <div className="cart-lines">
                {cart.items.map((item) => (
                  <div className="cart-line" key={item.dishId}>
                    <div className="cart-line-copy">
                      <b>{catalogueDisplayName(item.dishName)}</b>
                      <span>{money(item.unitPricePaise)} each</span>
                    </div>
                    <div className="quantity-control">
                      <button
                        disabled={busy}
                        aria-label={`Remove one ${catalogueDisplayName(item.dishName)}`}
                        onClick={() => void cartAction(item.dishId, Math.max(0, item.quantity - 1))}
                      >
                        −
                      </button>
                      <span>{item.quantity}</span>
                      <button
                        disabled={busy}
                        aria-label={`Add one ${catalogueDisplayName(item.dishName)}`}
                        onClick={() =>
                          void cartAction(item.dishId, Math.min(20, item.quantity + 1))
                        }
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="cart-empty">
                <span>＋</span>
                <b>Your cart is waiting</b>
                <p>Add something tasty from the recommendations and it’ll show up here.</p>
              </div>
            )}
            {cart?.items.length ? (
              <>
                <div className="cart-total">
                  <span>Subtotal</span>
                  <b>{money(cart.subtotalPaise ?? cart.totalPaise)}</b>
                </div>
                <div className="cart-total">
                  <span>Delivery & taxes</span>
                  <b>Included</b>
                </div>
                <div className="cart-total grand">
                  <span>Total</span>
                  <b>{money(cart.totalPaise)}</b>
                </div>
                <div className="cart-meta">
                  <span>◷ {cart.etaMinutes ?? '—'} min estimated</span>
                  <span>
                    Budget {money(cart.budgetCapPaise ?? account.profile.defaultBudgetPaise)}
                  </span>
                </div>
                <button
                  className="primary-button full-button preview-button"
                  disabled={busy}
                  onClick={() => void sendChat('Preview my order')}
                >
                  Review order <span>↗</span>
                </button>
              </>
            ) : (
              <div className="cart-bottom-note">
                Your preferences are applied automatically to every search.
              </div>
            )}
            <section
              className="recent-orders"
              aria-label="Order tracking"
              aria-labelledby="recent-orders-title"
            >
              <div className="recent-heading-row">
                <h3 id="recent-orders-title" className="recent-heading">
                  RECENT ORDERS
                </h3>
                <button
                  className="text-button"
                  type="button"
                  onClick={() => void refreshOrders()}
                  aria-label="Refresh order tracking"
                >
                  Refresh
                </button>
              </div>
              {orders.length === 0 ? (
                <p className="muted" role="status">
                  No recent orders.
                </p>
              ) : (
                orders.slice(0, 3).map((order) => (
                  <article className="recent-order" key={order.id}>
                    <div className="recent-order-summary">
                      <span className={`order-badge ${order.status.toLowerCase()}`}>
                        {order.status.replaceAll('_', ' ')}
                      </span>
                      <b>{money(order.totalPaise)}</b>
                      <time dateTime={order.placedAt}>
                        {new Date(order.placedAt).toLocaleDateString()}
                      </time>
                    </div>
                    {order.statusEvents && order.statusEvents.length > 0 && (
                      <ol
                        className="order-events"
                        aria-label={`Status history for order ${order.id}`}
                      >
                        {order.statusEvents.map((statusEvent, index) => (
                          <li key={`${statusEvent.toStatus}-${statusEvent.occurredAt}-${index}`}>
                            <span>{statusEvent.toStatus.replaceAll('_', ' ')}</span>
                            <time dateTime={statusEvent.occurredAt}>
                              {new Date(statusEvent.occurredAt).toLocaleTimeString([], {
                                hour: 'numeric',
                                minute: '2-digit',
                              })}
                            </time>
                          </li>
                        ))}
                      </ol>
                    )}
                    {['PLACED', 'ACCEPTED'].includes(order.status) && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={busy}
                        onClick={() => void cancelOrder(order.id)}
                      >
                        Cancel order
                      </button>
                    )}
                  </article>
                ))
              )}
            </section>
          </aside>
        </div>
      </section>

      {profileOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setProfileOpen(false);
          }}
        >
          <section
            className="profile-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="profile-title"
            ref={profileDialogRef}
          >
            <div className="modal-heading">
              <div>
                <span className="eyebrow">YOUR PREFERENCES</span>
                <h2 id="profile-title">Make it yours.</h2>
              </div>
              <button
                className="icon-button"
                onClick={() => setProfileOpen(false)}
                aria-label="Close profile"
              >
                ×
              </button>
            </div>
            <p className="muted">
              These settings are enforced by the backend when restaurants, menus, and carts are
              checked.
            </p>
            <form className="auth-form profile-form" onSubmit={saveProfile}>
              <label>
                Name
                <input
                  value={profileDraft.name}
                  onChange={(event) =>
                    setProfileDraft({ ...profileDraft, name: event.target.value })
                  }
                  required
                />
              </label>
              <div className="form-row">
                <label>
                  Diet
                  <select
                    value={profileDraft.diet}
                    onChange={(event) =>
                      setProfileDraft({ ...profileDraft, diet: event.target.value })
                    }
                  >
                    {diets.map((diet) => (
                      <option key={diet} value={diet}>
                        {diet}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  City
                  <select
                    value={profileDraft.city}
                    onChange={(event) =>
                      setProfileDraft({ ...profileDraft, city: event.target.value })
                    }
                  >
                    {cities.map((city) => (
                      <option key={city}>{city}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="form-row">
                <label>
                  Budget (₹)
                  <input
                    type="number"
                    min="1"
                    value={profileDraft.budget}
                    onChange={(event) =>
                      setProfileDraft({ ...profileDraft, budget: Number(event.target.value) })
                    }
                  />
                </label>
                <label>
                  Max spice (optional)
                  <select
                    value={profileDraft.maxSpiceLevel}
                    onChange={(event) =>
                      setProfileDraft({ ...profileDraft, maxSpiceLevel: event.target.value })
                    }
                  >
                    <option value="">No limit</option>
                    {[0, 1, 2, 3, 4, 5].map((level) => (
                      <option key={level}>{level}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                Allergies, comma separated
                <input
                  value={profileDraft.allergens}
                  onChange={(event) =>
                    setProfileDraft({ ...profileDraft, allergens: event.target.value })
                  }
                  placeholder="Peanuts, sesame"
                />
              </label>
              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              <div className="modal-actions">
                <button type="button" className="text-button" onClick={() => setProfileOpen(false)}>
                  Cancel
                </button>
                <button className="primary-button" disabled={profileSaving}>
                  {profileSaving ? 'Saving…' : 'Save preferences'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}
