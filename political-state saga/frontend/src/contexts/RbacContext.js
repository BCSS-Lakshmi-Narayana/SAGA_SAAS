import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from './AuthContext';
import api from '../lib/api';

const FEATURED_PAGES = new Set(['/candidates', '/alerts', '/grievances', '/events', '/viral-campaigns', '/intelligence-dashboard', '/settings', '/global-search']);

const normalizeRoutePath = (value) => {
    if (!value || typeof value !== 'string') return '/';
    const withoutQuery = value.split('?')[0].split('#')[0];
    const path = (withoutQuery.replace(/\/+$/, '') || '/').toLowerCase();

    if (path === '/andhra-pradesh-map') return '/constituency-map';
    if (path.startsWith('/reports/generate/')) return '/reports';
    if (path.startsWith('/instagram-monitor/')) return '/instagram-monitor';
    if (path.startsWith('/person-of-interest/')) return '/person-of-interest';
    if (path.startsWith('/access-management/')) return '/access-management';

    return path;
};

const RbacContext = createContext(null);

export const useRbac = () => {
    const context = useContext(RbacContext);
    if (!context) {
        throw new Error('useRbac must be used within RbacProvider');
    }
    return context;
};

export const RbacProvider = ({ children }) => {
    const { user } = useAuth();
    const [allowedPages, setAllowedPages] = useState([]);
    const [permissions, setPermissions] = useState({});
    // null = not resolved yet. Distinct from [] (a user allowed no widgets at
    // all), so the dashboard can show its cards while permissions load rather
    // than flashing an empty page.
    const [dashboardWidgets, setDashboardWidgets] = useState(null);
    const [loading, setLoading] = useState(true);

    const fetchPermissions = useCallback(async () => {
        try {
            setLoading(true);
            const response = await api.get('/rbac/my-permissions');
            setAllowedPages(Array.isArray(response.data.allowed_pages) ? response.data.allowed_pages : []);
            setPermissions(response.data.permissions || {});
            setDashboardWidgets(Array.isArray(response.data.dashboard_widgets) ? response.data.dashboard_widgets : null);
        } catch (error) {
            console.error('Failed to fetch permissions:', error);
            setAllowedPages([]);
            setPermissions({});
            setDashboardWidgets(null);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (!user) {
            setAllowedPages([]);
            setPermissions({});
            setDashboardWidgets(null);
            setLoading(false);
            return;
        }

        if (user.allowed_pages && Array.isArray(user.allowed_pages)) {
            setAllowedPages(user.allowed_pages);
            setPermissions(user.permissions || {});
            setDashboardWidgets(Array.isArray(user.dashboard_widgets) ? user.dashboard_widgets : null);
            setLoading(false);
            return;
        }

        fetchPermissions();
    }, [user, fetchPermissions]);

    const normalizedAllowedPages = useMemo(
        () => allowedPages.map((path) => normalizeRoutePath(path)),
        [allowedPages]
    );

    const refreshPermissions = useCallback(async () => {
        await fetchPermissions();
    }, [fetchPermissions]);

    const hasAccess = useCallback((pagePath) => {
        if (loading) return true;
        if (!user) return false;
        if (user.role === 'admin') return true;

        const normalizedPath = normalizeRoutePath(pagePath);
        if (normalizedAllowedPages.includes(normalizedPath)) return true;

        // Fallback for nested children of allowed modules.
        return normalizedAllowedPages.some((allowedPath) => (
            normalizedPath.startsWith(`${allowedPath}/`)
        ));
    }, [loading, user, normalizedAllowedPages]);

    const hasFeatureAccess = useCallback((pagePath, featureId) => {
        if (loading) return true;
        if (!user) return false;
        if (user.role === 'admin') return true;

        const normalizedPath = normalizeRoutePath(pagePath);
        const pagePerm = permissions?.[normalizedPath];

        if (!pagePerm || !pagePerm.enabled) return false;

        if (!FEATURED_PAGES.has(normalizedPath)) return true;

        if (!featureId || typeof featureId !== 'string') return false;
        if (!Array.isArray(pagePerm.features)) return false;
        return pagePerm.features.includes(featureId);
    }, [loading, permissions, user]);

    /**
     * Is this dashboard card switched on for the signed-in user?
     *
     * Unresolved (still loading, or a login payload from before the feature
     * existed) means show it — the same default-open rule the backend applies,
     * so a card is only ever hidden by a deliberate assignment.
     */
    const canSeeWidget = useCallback((widgetId) => {
        if (!Array.isArray(dashboardWidgets)) return true;
        return dashboardWidgets.includes(widgetId);
    }, [dashboardWidgets]);

    return (
        <RbacContext.Provider
            value={{
                allowedPages: normalizedAllowedPages,
                permissions,
                dashboardWidgets,
                canSeeWidget,
                hasAccess,
                hasFeatureAccess,
                normalizeRoutePath,
                refreshPermissions,
                loading
            }}
        >
            {children}
        </RbacContext.Provider>
    );
};

export default RbacContext;
