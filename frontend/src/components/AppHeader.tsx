import React, { useState } from 'react';
import {
    Alert,
    Avatar,
    Box,
    Button,
    Container,
    Divider,
    Menu,
    MenuItem,
    Snackbar,
} from '@mui/material';
import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../context/AuthContext';
import { useAppTheme } from '../context/ThemeContext';
import ThemeModeToggle from './ThemeModeToggle';
import EmailVerificationBanner from './EmailVerificationBanner';

const AppHeader: React.FC = () => {
    const { isAuthenticated, user, logout } = useAuth();
    const { mode } = useAppTheme();
    const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
    const [logoutFailed, setLogoutFailed] = useState(false);
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const isLanding = pathname === '/';
    const initials = user?.name?.slice(0, 1)?.toUpperCase() || user?.email?.slice(0, 1)?.toUpperCase() || 'U';

    const closeMenu = () => setAnchorEl(null);

    const handleLogout = async () => {
        closeMenu();
        setLogoutFailed(false);
        try {
            await logout();
            navigate('/');
        } catch {
            setLogoutFailed(true);
        }
    };

    return (
        <>
            <Box component="header" className="site-header">
                <Container maxWidth="xl" className="site-header-inner">
                    <RouterLink className="site-brand" to={isAuthenticated ? '/my-subs' : '/'} aria-label="ValuTir home">
                        <img src={mode === 'dark' ? '/brand/header-logo-dark.svg' : '/brand/header-logo.svg'} alt="ValuTir" />
                    </RouterLink>

                    <Box component="nav" className="site-nav" aria-label="Main navigation">
                        {isAuthenticated ? (
                            <>
                                <Button component={RouterLink} to="/my-subs" className={pathname === '/my-subs' ? 'active' : ''}>
                                    Subs
                                </Button>
                                <Button component={RouterLink} to="/calendar" className={pathname.startsWith('/calendar') ? 'active' : ''}>
                                    Calendar
                                </Button>
                                <Button component={RouterLink} to="/insights" className={pathname === '/insights' ? 'active' : ''}>
                                    Insights
                                </Button>
                                <ThemeModeToggle />
                                <Button
                                    className="account-trigger"
                                    aria-label="Open account menu"
                                    aria-haspopup="true"
                                    onClick={(event) => setAnchorEl(event.currentTarget)}
                                    endIcon={<KeyboardArrowDownRoundedIcon />}
                                >
                                    <Avatar className="account-avatar">{initials}</Avatar>
                                </Button>
                                <Menu
                                    anchorEl={anchorEl}
                                    open={Boolean(anchorEl)}
                                    onClose={closeMenu}
                                    anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                                    transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                                    PaperProps={{ className: 'account-menu' }}
                                >
                                    <MenuItem disabled className="account-menu-email">{user?.email}</MenuItem>
                                    <Divider />
                                    <MenuItem component={RouterLink} to="/profile" selected={pathname === '/profile'} onClick={closeMenu}>
                                        Profile
                                    </MenuItem>
                                    <MenuItem component={RouterLink} to="/preferences" selected={pathname === '/preferences'} onClick={closeMenu}>
                                        Preferences
                                    </MenuItem>
                                    {user?.admin && (
                                        <MenuItem component={RouterLink} to="/admin" selected={pathname === '/admin'} onClick={closeMenu}>
                                            Admin
                                        </MenuItem>
                                    )}
                                    <Divider />
                                    <MenuItem onClick={() => void handleLogout()}>Log out</MenuItem>
                                </Menu>
                            </>
                        ) : (
                            <>
                                {isLanding && <RouterLink to="/calculator">Calculator</RouterLink>}
                                {isLanding && <a href="#the-app">How it works</a>}
                                {isLanding && <a href="#free">Free plan</a>}
                                {!isLanding && <Button component={RouterLink} to="/calculator" className={pathname.endsWith('calculator') ? 'active' : ''}>Calculator</Button>}
                                {!isLanding && <Button component={RouterLink} to="/plans" className={pathname === '/plans' ? 'active' : ''}>Plans</Button>}
                                <ThemeModeToggle />
                                <Button component={RouterLink} to="/login" className="signin-link">Sign in</Button>
                                <Button component={RouterLink} to="/register" variant="contained" className="header-cta">
                                    Try it out
                                </Button>
                            </>
                        )}
                    </Box>
                </Container>
            </Box>
            <EmailVerificationBanner />
            <Snackbar open={logoutFailed} anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
                <Alert severity="error" onClose={() => setLogoutFailed(false)}>
                    Logging out failed, so you may still be signed in on this browser. Check your connection and try again.
                </Alert>
            </Snackbar>
        </>
    );
};

export default AppHeader;
