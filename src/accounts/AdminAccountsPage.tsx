import React, { FormEvent, useEffect, useState } from 'react';
import PageHero from '../components/PageHero';
import { accountRequest, AccountApiError, AccountUser } from './api';

type PageProps = {
  onSessionExpired: () => void;
};

type Credentials = { username: string; password: string };

type FormProps = {
  user?: AccountUser;
  pending: boolean;
  onSave: (credentials: Credentials) => Promise<boolean>;
  onCancel?: () => void;
};

function AccountForm({ user, pending, onSave, onCancel }: FormProps) {
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const saved = await onSave({
      username: String(data.get('username')).trim(),
      password: String(data.get('password')),
    });
    if (saved) form.reset();
  }

  return (
    <form className={user ? 'account-edit-form' : undefined} onSubmit={handleSubmit}>
      <fieldset className="account-form" disabled={pending}>
        <label>
          ユーザー名
          <input name="username" defaultValue={user?.username} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
        </label>
        <label>
          {user ? '新しいパスワード（任意）' : '初期パスワード'}
          <input name="password" type="password" autoComplete="new-password" required={!user} />
          <small>12〜128文字{user && '。変更しない場合は空欄にしてください。'}</small>
        </label>
        <div className="account-actions">
          <button className="account-button" type="submit">{user ? '変更を保存' : 'アカウントを作成'}</button>
          {onCancel && <button className="account-button account-button-secondary" type="button" onClick={onCancel}>キャンセル</button>}
        </div>
      </fieldset>
    </form>
  );
}

type UserAction = { kind: 'edit' | 'delete'; id: number };
type Feedback = { target: 'create' | 'list'; message: string; error?: boolean };

export default function AdminAccountsPage({ onSessionExpired }: PageProps) {
  const [users, setUsers] = useState<AccountUser[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [action, setAction] = useState<UserAction | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    accountRequest<{ users: AccountUser[] }>('admin/users', { signal: controller.signal })
      .then(({ users }) => {
        if (!controller.signal.aborted) setUsers(users);
      })
      .catch((error: AccountApiError) => {
        if (controller.signal.aborted) return;
        if (error.status === 401) onSessionExpired();
        else setLoadError(error.message);
      });
    return () => controller.abort();
  }, [loadAttempt, onSessionExpired]);

  async function runMutation(target: Feedback['target'], mutate: () => Promise<string>) {
    setPending(true);
    setFeedback(null);
    try {
      setFeedback({ target, message: await mutate() });
      return true;
    } catch (caught) {
      const error = caught as AccountApiError;
      if (error.status === 401) onSessionExpired();
      else setFeedback({ target, message: error.message, error: true });
      return false;
    } finally {
      setPending(false);
    }
  }

  function createUser(credentials: Credentials) {
    return runMutation('create', async () => {
      const { user } = await accountRequest<{ user: AccountUser }>('admin/users', {
        method: 'POST',
        body: credentials,
      });
      setUsers((current) => [...(current ?? []), user]);
      return `「${user.username}」を作成しました。`;
    });
  }

  function updateUser(user: AccountUser, { username, password }: Credentials) {
    return runMutation('list', async () => {
      const changes: Record<string, string> = {};
      if (username !== user.username) changes.username = username;
      if (password) changes.password = password;

      if (!Object.keys(changes).length) {
        setAction(null);
        return '変更された項目はありません。';
      }

      const { user: updatedUser } = await accountRequest<{ user: AccountUser }>(`admin/users/${user.id}`, {
        method: 'PATCH',
        body: changes,
      });
      setUsers((current) => current?.map((account) => account.id === user.id ? updatedUser : account) ?? null);
      setAction(null);
      return `「${updatedUser.username}」を更新しました。`;
    });
  }

  function deleteUser(user: AccountUser) {
    return runMutation('list', async () => {
      await accountRequest<void>(`admin/users/${user.id}`, { method: 'DELETE' });
      setUsers((current) => current?.filter((account) => account.id !== user.id) ?? null);
      setAction(null);
      return `「${user.username}」を削除しました。`;
    });
  }

  function selectAction(nextAction: UserAction | null) {
    setAction(nextAction);
    setFeedback(null);
  }

  return (
    <main className="portfolio-page account-page">
      <PageHero title="アカウント管理" />
      <div className="portfolio-section account-management-grid">
        <section className="portfolio-card account-panel" aria-labelledby="account-create-title">
          <h2 id="account-create-title">一般アカウントを作成</h2>
          <AccountForm pending={pending || users === null} onSave={createUser} />
          {feedback?.target === 'create' && <FeedbackMessage feedback={feedback} />}
        </section>
        <section className="portfolio-card account-panel" aria-labelledby="account-list-title">
          <h2 id="account-list-title">一般アカウント一覧</h2>
          {feedback?.target === 'list' && <FeedbackMessage feedback={feedback} />}
          {loadError ? (
            <>
              <p className="account-error" role="alert">{loadError}</p>
              <button className="account-button account-button-secondary" type="button" onClick={() => {
                setLoadError('');
                setLoadAttempt((attempt) => attempt + 1);
              }}>再読み込み</button>
            </>
          ) : users === null ? (
            <p className="account-description" role="status">アカウントを読み込み中…</p>
          ) : users.length === 0 ? (
            <p className="account-description">一般アカウントはまだありません。</p>
          ) : (
            <ul className="account-list">
              {users.map((user) => (
                <li key={user.id}>
                  <div className="account-row">
                    <strong>{user.username}</strong>
                    <div className="account-actions">
                      <button className="account-button account-button-secondary" type="button" disabled={pending}
                        aria-label={`${user.username}を編集`}
                        onClick={() => selectAction({ kind: 'edit', id: user.id })}>編集</button>
                      <button className="account-button account-button-danger-outline" type="button" disabled={pending}
                        aria-label={`${user.username}を削除`}
                        onClick={() => selectAction({ kind: 'delete', id: user.id })}>削除</button>
                    </div>
                  </div>
                  {action?.id === user.id && (action.kind === 'edit' ? (
                    <AccountForm user={user} pending={pending} onSave={(credentials) => updateUser(user, credentials)}
                      onCancel={() => selectAction(null)} />
                  ) : (
                    <div className="account-delete-confirmation" role="group" aria-label="削除の確認">
                      <p>「{user.username}」を削除しますか？</p>
                      <div className="account-actions">
                        <button className="account-button account-button-danger" type="button" disabled={pending}
                          onClick={() => deleteUser(user)}>削除を確定</button>
                        <button className="account-button account-button-secondary" type="button" disabled={pending}
                          onClick={() => selectAction(null)}>キャンセル</button>
                      </div>
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}

function FeedbackMessage({ feedback }: { feedback: Feedback }) {
  return (
    <p className={feedback.error ? 'account-error' : 'account-success'} role={feedback.error ? 'alert' : 'status'}>
      {feedback.message}
    </p>
  );
}
