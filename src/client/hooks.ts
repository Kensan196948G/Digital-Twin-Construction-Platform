import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';

export function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return '予期しないエラーが発生しました';
}

export interface ToastState {
  tone: 'ok' | 'warn' | 'bad';
  title: string;
  body?: string;
}

export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  return {
    toast,
    show: (next: ToastState) => setToast(next),
    clear: () => setToast(null),
  };
}

export function useApiData<T>(load: () => Promise<T>, deps: unknown[]) {
  const loadRef = useRef(load);
  loadRef.current = load;
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await loadRef.current();
      setData(next);
    } catch (loadError) {
      setError(messageOf(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    // deps は呼び出し側が渡す再取得条件
  }, [refresh, ...deps]);

  return { data, loading, error, refresh, setData, setError };
}
