import { useCallback, useState } from 'react';
import { useAccountErrorHandler } from './useAccountErrorHandler';
import { type AccountExportKind, fetchAccountExport } from '../services/account';
import { saveFile } from '../utils/download';

/** Downloads the user's data; tracks which download is running and the last error. */
export function useAccountExport() {
    const handleError = useAccountErrorHandler();
    const [working, setWorking] = useState<AccountExportKind | null>(null);
    const [error, setError] = useState('');

    const download = useCallback(async (kind: AccountExportKind, view?: 'personal' | 'business') => {
        setError('');
        setWorking(kind);
        try {
            const { blob, filename } = await fetchAccountExport(kind, view);
            saveFile(blob, filename);
            return true;
        } catch (requestError) {
            const message = handleError(requestError);
            if (message) {
                setError(message);
            }
            return false;
        } finally {
            setWorking(null);
        }
    }, [handleError]);

    return { download, working, error };
}
