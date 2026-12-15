import { useEffect, useState } from 'react';
import { listSubscriptions } from '../services/subscriptions';
import type { SubscriptionRecord } from '../types/subscription';
import { useAccountErrorHandler } from './useAccountErrorHandler';

type SubscriptionsState = {
    subscriptions: SubscriptionRecord[];
    loading: boolean;
    error: string | null;
};

/**
 * The signed-in user's subscriptions; signs out and goes to /login on a 401. A new `reloadKey`
 * loads the list again (the dashboard passes the calculator's save result).
 */
export const useSubscriptions = (reloadKey?: unknown): SubscriptionsState => {
    const errorMessage = useAccountErrorHandler();
    const [state, setState] = useState<SubscriptionsState>({ subscriptions: [], loading: true, error: null });

    useEffect(() => {
        let cancelled = false;
        listSubscriptions().then(
            (subscriptions) => {
                if (!cancelled) setState({ subscriptions, loading: false, error: null });
            },
            (error: unknown) => {
                const message = errorMessage(error);
                if (!cancelled && message !== null) setState({ subscriptions: [], loading: false, error: message });
            },
        );
        return () => {
            cancelled = true;
        };
    }, [errorMessage, reloadKey]);

    return state;
};
