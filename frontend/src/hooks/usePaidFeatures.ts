import { useEffect, useState } from 'react';
import { fetchBillingStatus } from '../services/account';

/**
 * Whether the signed-in account has every paid feature (the unlock, or an admin account); null while
 * loading or when it couldn't be loaded. The server checks it again on every request that needs it.
 */
export function usePaidFeatures(): boolean | null {
    const [paidFeatures, setPaidFeatures] = useState<boolean | null>(null);

    useEffect(() => {
        let active = true;
        fetchBillingStatus()
            .then((status) => active && setPaidFeatures(status.paidFeatures))
            .catch(() => active && setPaidFeatures(null));
        return () => {
            active = false;
        };
    }, []);

    return paidFeatures;
}
