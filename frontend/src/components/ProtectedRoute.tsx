import React from 'react';
import { Navigate, useLocation } from 'react-router';
import { useAuth } from '../context/AuthContext';

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { status } = useAuth();
    const location = useLocation();

    // One request decides it (AuthContext); render nothing rather than a screen without its data.
    if (status === 'loading') {
        return null;
    }
    if (status === 'signedOut') {
        return <Navigate to="/login" replace state={{ from: location }} />;
    }

    return <>{children}</>;
};

export default ProtectedRoute;
