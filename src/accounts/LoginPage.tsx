import React, { FormEvent, useEffect, useRef, useState } from 'react';
import PageHero from '../components/PageHero';
import { accountRequest, AccountApiError, AccountUser } from './api';

type Props = {
  onLogin: (user: AccountUser) => void;
};

type AuthenticatorChallenge = { challenge: string; setupKey?: string };
type LoginResult = { user: AccountUser } | AuthenticatorChallenge;

function AuthenticatorSetup({ setupKey }: { setupKey: string }) {
  const keyInput = useRef<HTMLInputElement>(null);
  const [copyMessage, setCopyMessage] = useState('');

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(setupKey);
      setCopyMessage('設定キーをコピーしました。');
    } catch {
      keyInput.current?.focus();
      keyInput.current?.select();
      setCopyMessage('選択した設定キーをコピーしてください。');
    }
  }

  return (
    <div className="account-totp-setup">
      <p>認証アプリでアカウントを追加し、設定キーの手動入力を選びます。種類は「時間ベース」に設定してください。</p>
      <div className="account-totp-key">
        <label>
          設定キー
          <input ref={keyInput} value={setupKey} readOnly autoComplete="off" spellCheck={false} />
        </label>
        <button type="button" className="account-button account-button-secondary" onClick={copyKey}>設定キーをコピー</button>
      </div>
      {copyMessage && <p className="account-description" role="status">{copyMessage}</p>}
    </div>
  );
}

export default function LoginPage({ onLogin }: Props) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [username, setUsername] = useState('');
  const [challenge, setChallenge] = useState<AuthenticatorChallenge | null>(null);
  const [code, setCode] = useState('');
  const codeInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const focusPassword = useRef(false);

  useEffect(() => {
    if (pending) return;
    if (challenge) codeInput.current?.focus();
    else if (focusPassword.current) {
      focusPassword.current = false;
      passwordInput.current?.focus();
    }
  }, [challenge, pending]);

  function restartLogin() {
    focusPassword.current = true;
    setChallenge(null);
    setCode('');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError('');

    try {
      if (challenge) {
        const { user } = await accountRequest<{ user: AccountUser }>('auth/totp', {
          method: 'POST',
          body: { challenge: challenge.challenge, code },
        });
        onLogin(user);
      } else {
        const result = await accountRequest<LoginResult>('auth/login', {
          method: 'POST',
          body: { username: username.trim(), password: String(form.get('password')) },
        });
        if ('user' in result) onLogin(result.user);
        else setChallenge(result);
      }
    } catch (caught) {
      setError((caught as Error).message);
      if (challenge && caught instanceof AccountApiError) {
        if (caught.status === 410 || caught.status === 429) restartLogin();
        else if (caught.status === 401) setCode('');
      }
    } finally {
      setPending(false);
    }
  }

  const title = challenge ? '二段階認証' : 'ログイン';
  return (
    <main className="portfolio-page account-page account-page-narrow">
      <PageHero title={title}>
        {challenge ? (
          <p id="account-totp-instructions">
            {challenge.setupKey ? '認証アプリを設定し、表示された6桁のコードを入力してください。' :
              '認証アプリに表示された6桁のコードを入力してください。'}
          </p>
        ) : <p>一般アカウントは管理者が発行します。</p>}
      </PageHero>
      <form className="portfolio-card account-panel account-login-panel" aria-label={title} onSubmit={handleSubmit}>
        <fieldset key={title} className="account-form" disabled={pending}>
          {challenge ? (
            <>
              {challenge.setupKey && <AuthenticatorSetup setupKey={challenge.setupKey} />}
              <label>
                認証コード
                <input ref={codeInput} name="code" inputMode="numeric" autoComplete="one-time-code" required
                  pattern="[0-9]{6}" value={code} aria-describedby="account-totp-instructions"
                  onChange={event => setCode(event.currentTarget.value.normalize('NFKC').replace(/\D/g, '').slice(0, 6))} />
              </label>
            </>
          ) : (
            <>
              <label>
                ユーザー名
                <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required
                  value={username} onChange={event => setUsername(event.currentTarget.value)} />
              </label>
              <label>
                パスワード
                <input ref={passwordInput} name="password" type="password" autoComplete="current-password" required />
              </label>
            </>
          )}
          {error && <p className="account-error" role="alert">{error}</p>}
          {challenge ? (
            <div className="account-totp-actions">
              <button className="account-button" type="submit" disabled={code.length !== 6}>
                {pending ? '確認中…' : '認証してログイン'}
              </button>
              <button className="account-button account-button-secondary" type="button" onClick={() => {
                setError('');
                restartLogin();
              }}>ログインに戻る</button>
            </div>
          ) : (
            <button className="account-button" type="submit">
              {pending ? 'ログイン中…' : 'ログイン'}
            </button>
          )}
        </fieldset>
      </form>
    </main>
  );
}
