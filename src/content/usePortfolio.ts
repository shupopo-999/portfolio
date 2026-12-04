import { useEffect, useRef, useState } from 'react';
import { accountRequest, AccountApiError, AccountUser } from '../accounts/api';
import { PortfolioDocument, PortfolioSnapshot, UpdatePortfolio } from './model';

type OwnedSnapshot = PortfolioSnapshot & { userId: number };
type PortfolioDraft = OwnedSnapshot & { editing: boolean };

export function usePortfolio(user: AccountUser | null, locationKey: string, onSessionExpired: () => void) {
  const userId = user?.id;
  const role = user?.role;
  const [stored, setStored] = useState<OwnedSnapshot | null>(null);
  const [draft, setDraft] = useState<PortfolioDraft | null>(null);
  const [loadError, setLoadError] = useState('');
  const [editError, setEditError] = useState('');
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const sessionWrites = useRef({ pending: 0 });
  const snapshot = userId !== undefined && stored?.userId === userId ? stored : null;
  const activeDraft = role === 'admin' && draft?.userId === userId ? draft : null;
  const hasDraft = activeDraft !== null;
  const editing = activeDraft?.editing === true;
  const hasUnsavedChanges = hasDraft && activeDraft.document !== snapshot?.document;

  useEffect(() => {
    sessionWrites.current = { pending: 0 };
    setDraft(null);
    setEditError('');
    setNotice('');
    setBusy(false);
  }, [userId, role]);

  useEffect(() => {
    if (userId === undefined) {
      setStored(null);
      setLoadError('');
      return;
    }
    if (hasDraft) return;

    const controller = new AbortController();
    setLoadError('');
    accountRequest<PortfolioSnapshot>('portfolio', { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) setStored({ ...result, userId });
      })
      .catch((error: AccountApiError) => {
        if (controller.signal.aborted) return;
        if (error.status === 401) onSessionExpired();
        else setLoadError(error.message);
      });
    return () => controller.abort();
  }, [userId, locationKey, attempt, hasDraft, onSessionExpired]);

  function toggleEditing() {
    if (role !== 'admin' || !snapshot || sessionWrites.current.pending) return;
    setNotice('');
    if (!activeDraft) setEditError('');
    setDraft(current => {
      if (!current || current.userId !== userId) return { ...snapshot, editing: true };
      if (current.editing && current.document === snapshot.document) return null;
      return { ...current, editing: !current.editing };
    });
  }

  const update: UpdatePortfolio = change => {
    if (!editing) return;
    setEditError('');
    setDraft(current => {
      if (!current?.editing || current.userId !== userId) return current;
      const document = change(current.document);
      return document === current.document ? current : { ...current, document };
    });
  };

  function discard() {
    if (!activeDraft || sessionWrites.current.pending) return;
    setDraft(null);
    setEditError('');
    setNotice('');
  }

  async function save() {
    const writes = sessionWrites.current;
    if (!activeDraft?.editing || !hasUnsavedChanges || writes.pending) return;
    writes.pending += 1;
    setBusy(true);
    setEditError('');
    try {
      const { revision, document, userId } = activeDraft;
      const saved = await accountRequest<PortfolioSnapshot>('admin/portfolio', {
        method: 'PUT',
        body: { revision, document },
      });
      if (writes !== sessionWrites.current) return;
      const savedSnapshot = { ...saved, userId };
      setStored(savedSnapshot);
      setDraft(current => current && current.userId === userId ? {
        ...savedSnapshot,
        editing: current.editing,
        document: current.document === document ? saved.document : current.document,
      } : current);
      setNotice('編集内容を保存しました。');
    } catch (caught) {
      if (writes !== sessionWrites.current) return;
      const error = caught as AccountApiError;
      if (error.status === 401) onSessionExpired();
      else setEditError(error.message);
    } finally {
      writes.pending -= 1;
      if (writes === sessionWrites.current) setBusy(writes.pending > 0);
    }
  }

  async function uploadImage(file: File) {
    if (!editing) throw new Error('管理者の編集モードで画像を選択してください。');
    if (file.size > 5 * 1024 * 1024) throw new Error('画像は5 MB以下にしてください。');
    const writes = sessionWrites.current;
    writes.pending += 1;
    setBusy(true);
    try {
      const { src } = await accountRequest<{ src: string }>('admin/portfolio/images', {
        method: 'POST',
        body: file,
      });
      if (writes !== sessionWrites.current) throw new Error('編集セッションが終了しました。');
      return src;
    } catch (caught) {
      if (writes === sessionWrites.current && (caught as AccountApiError).status === 401) onSessionExpired();
      throw caught;
    } finally {
      writes.pending -= 1;
      if (writes === sessionWrites.current) setBusy(writes.pending > 0);
    }
  }

  const document: PortfolioDocument | null = activeDraft?.document ?? snapshot?.document ?? null;
  return {
    document,
    editing,
    hasUnsavedChanges,
    busy,
    loadError,
    editError,
    notice,
    retry: () => setAttempt(count => count + 1),
    toggleEditing,
    update,
    discard,
    save,
    uploadImage,
  };
}

export type PortfolioState = ReturnType<typeof usePortfolio>;
