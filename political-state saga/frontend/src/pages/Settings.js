import React, { useState, useEffect } from 'react';
import api from '../lib/api';
import { useTenantLanguages, WILDCARD } from '../lib/tenantLanguages';
import { Save, Plus, Trash2, TrendingUp, Wand2, Activity, ShieldAlert, Zap, Radio, MessageSquare, Youtube, Facebook, Instagram, Loader2, AlertTriangle } from 'lucide-react';
import { cn } from '../lib/utils';
import { Card } from '../components/ui/card';

// Inline X (Twitter) logo — lucide has no brand mark for X.
const XLogo = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor" xmlns="http://www.w3.org/2000/svg">
    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
  </svg>
);
import { Button } from '../components/ui/button';
import { Switch } from '../components/ui/switch';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { ScrollArea } from '../components/ui/scroll-area';
import { toast } from 'sonner';
import Sources from './Sources';
import { Badge } from '../components/ui/badge';
import AccessManagement from './AccessManagement';
import UnrestPredictor from './UnrestPredictor';
import ConfigurationDiagnostics from './ConfigurationDiagnostics';
import ConstituencyLeaderPopularity from '../components/settings/ConstituencyLeaderPopularity';
import { useRbac } from '../contexts/RbacContext';
import { useAuth } from '../contexts/AuthContext';
import { useRegisterRefresh } from '../components/PageRefresh';

const SETTINGS_TABS = [
  { key: 'unrest', featureId: 'unrest_predictor_tab_access' },
  { key: 'sources', featureId: 'profile_tab_access' },
  { key: 'keywords', featureId: 'Keywords_tab_access' },
  { key: 'access', featureId: 'access_management_tab_access' },
  { key: 'general', featureId: 'configuration_tab_access' },
  { key: 'leader-popularity', featureId: 'leader_popularity_tab_access' },
  { key: 'diagnostics', featureId: 'diagnostics_tab_access' }
];

const Settings = () => {
  const { user } = useAuth();
  const { hasFeatureAccess } = useRbac();
  const isAdmin = user?.role === 'admin';
  const visibleSettingsTabs = SETTINGS_TABS.filter(
    (tab) => isAdmin || hasFeatureAccess('/settings', tab.featureId)
  );
  const canAddProfile = isAdmin || hasFeatureAccess('/settings', 'add_profile');
  const canAddKeywords = isAdmin || hasFeatureAccess('/settings', 'add_keywords');
  // Configuration-tab card sub-permissions — each card is hidden unless granted.
  const canSeeProfileMonitoring = isAdmin || hasFeatureAccess('/settings', 'profile_monitoring');
  const canSeeRiskLevels = isAdmin || hasFeatureAccess('/settings', 'risk_levels');
  const canSeeViralAlerts = isAdmin || hasFeatureAccess('/settings', 'viral_alerts');
  const canSeeEventsMonitoring = isAdmin || hasFeatureAccess('/settings', 'events_monitoring');
  const canSeeGrievanceMonitoring = isAdmin || hasFeatureAccess('/settings', 'grievance_monitoring');
  const [settings, setSettings] = useState(null);
  const [keywords, setKeywords] = useState([]);
  const [loading, setLoading] = useState(true);
  // language starts empty: it is filled from this client's monitoring languages
  // once they load, rather than assuming English.
  const [newKeyword, setNewKeyword] = useState({ category: 'violence', language: '', keyword: '' });
  const tenantLanguages = useTenantLanguages();

  // Point the picker at this client's first language once the list arrives.
  useEffect(() => {
    if (!tenantLanguages.loading && tenantLanguages.codes.length) {
      setNewKeyword((prev) => (prev.language ? prev : { ...prev, language: tenantLanguages.codes[0] }));
    }
  }, [tenantLanguages]);
  const [transliterationEnabled, setTransliterationEnabled] = useState(true);
  const [suggestions, setSuggestions] = useState([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [thresholds, setThresholds] = useState([]);

  const [thresholdsLoading, setThresholdsLoading] = useState(false);
  const [activeTab, setActiveTab] = useState('unrest');

  useEffect(() => {
    if (visibleSettingsTabs.length && !visibleSettingsTabs.some((tab) => tab.key === activeTab)) {
      setActiveTab(visibleSettingsTabs[0].key);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleSettingsTabs.map((t) => t.key).join(','), activeTab]);
  const [monPlatformTab, setMonPlatformTab] = useState('x');
  const [isSaving, setIsSaving] = useState(false);



  // Transliteration logic
  const handleKeywordChange = async (e) => {
    const val = e.target.value;
    setNewKeyword(prev => ({ ...prev, keyword: val }));

    if (transliterationEnabled &&
      newKeyword.language !== 'en' &&
      newKeyword.language !== 'all') {

      const words = val.split(' ');
      const lastWord = words[words.length - 1];
      const isSpace = val.endsWith(' ');

      if (isSpace && words.length > 1) {
        const wordToConvert = words[words.length - 2];
        if (wordToConvert) {
          // Google input-tools takes <lang>-t-i0-und for any language. The old
          // ternary sent Hindi for everything that was not Telugu, so a Punjabi
          // keyword came back in Devanagari.
          const langCode = `${newKeyword.language}-t-i0-und`;
          try {
            const response = await fetch(
              `https://inputtools.google.com/request?text=${encodeURIComponent(wordToConvert)}&itc=${langCode}&num=1&cp=0&cs=1&ie=utf-8&oe=utf-8`
            );
            const data = await response.json();
            if (data[0] === 'SUCCESS' && data[1] && data[1][0] && data[1][0][1]) {
              const transliteratedWord = data[1][0][1][0];
              const newVal = val.substring(0, val.lastIndexOf(wordToConvert)) + transliteratedWord + ' ';
              setNewKeyword(prev => ({ ...prev, keyword: newVal }));
            }
          } catch (err) { }
        }
        setSuggestions([]);
        return;
      }

      if (lastWord && lastWord.length > 0) {
        const langCode = `${newKeyword.language}-t-i0-und`;
        try {
          const response = await fetch(
            `https://inputtools.google.com/request?text=${encodeURIComponent(lastWord)}&itc=${langCode}&num=5&cp=0&cs=1&ie=utf-8&oe=utf-8`
          );
          const data = await response.json();
          if (data[0] === 'SUCCESS' && data[1] && data[1][0] && data[1][0][1]) {
            setSuggestions(data[1][0][1]);
          } else {
            setSuggestions([]);
          }
        } catch (err) {
          setSuggestions([]);
        }
      } else {
        setSuggestions([]);
      }
    } else {
      setSuggestions([]);
    }
  };

  const handleSuggestionClick = (suggestion) => {
    const val = newKeyword.keyword;
    const words = val.split(' ');
    words.pop();
    words.push(suggestion);
    const newVal = words.join(' ') + ' ';
    setNewKeyword(prev => ({ ...prev, keyword: newVal }));
    setSuggestions([]);

    setTimeout(() => {
      document.querySelector('input[name="keywordInput"]')?.focus();
    }, 10);
  };

  useEffect(() => {
    fetchData();
    fetchThresholds();
  }, []);

  // This page owns three server reads — settings, keywords and the velocity
  // thresholds — which live in this component's state and back the Configuration
  // and Keywords tabs, so they are reloaded whichever tab is open.
  // It covers only those three: the tabs that fetch for themselves (Unrest
  // predictor, Access Management) register their own loaders, and because Radix
  // unmounts inactive TabsContent only the visible one is registered alongside
  // this — which is what makes the header button reload what is on screen.
  // Neither fetcher takes a parameter or reads page state: deps are empty.
  useRegisterRefresh(() => Promise.all([fetchData(), fetchThresholds()]), []);

  const fetchData = async () => {
    try {
      const [settingsRes, keywordsRes] = await Promise.all([
        api.get('/settings'),
        api.get('/keywords')
      ]);
      setSettings(settingsRes.data);
      setKeywords(keywordsRes.data);
    } catch (error) {
      toast.error('Failed to load settings');
    } finally {
      setLoading(false);
    }
  };

  const fetchThresholds = async () => {
    try {
      setThresholdsLoading(true);
      const res = await api.get('/alert-thresholds');
      setThresholds(res.data);
    } catch (error) {
      toast.error('Failed to load velocity thresholds');
    } finally {
      setThresholdsLoading(false);
    }
  };

  const handleSaveThresholds = async () => {
    try {
      await api.put('/alert-thresholds/bulk', { thresholds });
      toast.success('Velocity thresholds saved successfully');
    } catch (error) {
      toast.error('Failed to save thresholds');
    }
  };



  const updateThreshold = (platform, metric, field, value) => {
    setThresholds(prev => prev.map(t =>
      t.platform === platform
        ? { ...t, [field]: parseInt(value) || 0 }
        : t
    ));
  };

  const handleSaveSettings = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    try {
      await api.put('/settings', settings);
      toast.success('Settings saved successfully');
    } catch (error) {
      toast.error('Failed to save settings');
    }
  };

  const handleAddKeyword = async (e) => {
    e.preventDefault();
    try {
      await api.post('/keywords', newKeyword);
      toast.success('Keyword added successfully');
      setDialogOpen(false);
      setNewKeyword({ category: 'violence', language: 'en', keyword: '' });
      fetchData();
    } catch (error) {
      toast.error('Failed to add keyword');
    }
  };

  const handleDeleteKeyword = async (id) => {
    try {
      await api.delete(`/keywords/${id}`);
      toast.success('Keyword deleted successfully');
      fetchData();
    } catch (error) {
      toast.error('Failed to delete keyword');
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[300px]">
        <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-primary"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-300 p-4 md:p-6 lg:p-8 max-w-none" data-testid="settings-page">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Settings</h1>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="h-9 p-1">
          {visibleSettingsTabs.some((t) => t.key === 'unrest') && (
            <TabsTrigger value="unrest" className="text-xs px-4">Unrest predictor</TabsTrigger>
          )}
          {visibleSettingsTabs.some((t) => t.key === 'sources') && (
            <TabsTrigger value="sources" className="text-xs px-4">Profiles</TabsTrigger>
          )}
          {visibleSettingsTabs.some((t) => t.key === 'keywords') && (
            <TabsTrigger value="keywords" className="text-xs px-4">Keywords</TabsTrigger>
          )}
          {visibleSettingsTabs.some((t) => t.key === 'access') && (
            <TabsTrigger value="access" className="text-xs px-4">Access Management</TabsTrigger>
          )}
          {visibleSettingsTabs.some((t) => t.key === 'general') && (
            <TabsTrigger value="general" className="text-xs px-4">Configuration</TabsTrigger>
          )}
          {visibleSettingsTabs.some((t) => t.key === 'leader-popularity') && (
            <TabsTrigger value="leader-popularity" className="text-xs px-4">Leader Popularity</TabsTrigger>
          )}
          {visibleSettingsTabs.some((t) => t.key === 'diagnostics') && (
            <TabsTrigger value="diagnostics" className="text-xs px-4">Diagnostics</TabsTrigger>
          )}
        </TabsList>

        {/* Configuration diagnostics — both probes are read-only. Mounted only
            while open, like Leader Popularity, so an unopened tab costs nothing
            (and never touches the shared GPU). */}
        <TabsContent value="diagnostics" className="space-y-4">
          {activeTab === 'diagnostics' && <ConfigurationDiagnostics />}
        </TabsContent>

        {/* Constituency Leader Popularity — per seat, who is discussed and whether
            it helps them. Mounted only while its tab is open: it fetches on mount
            and Radix keeps inactive TabsContent unmounted, so an unopened tab
            costs no request. */}
        <TabsContent value="leader-popularity" className="space-y-4">
          {activeTab === 'leader-popularity' && <ConstituencyLeaderPopularity />}
        </TabsContent>

        {/* General Settings */}
        <TabsContent value="general" className="space-y-4">
          {/* ── Row 1: Profile Monitoring + Risk Levels + Viral Alerts ── */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Profile Monitoring (per-platform × per-category frequency, in hours) */}
            {canSeeProfileMonitoring && (
            <Card className="border shadow-sm">
              <div className="flex items-center justify-between px-4 py-2.5 border-b">
                <div className="flex items-center gap-2">
                  <Activity className="h-4 w-4 text-primary" />
                  <h3 className="text-sm font-semibold">Profile Monitoring</h3>
                </div>
                <Switch className="scale-90"
                  checked={settings?.api_config?.monitoring?.enabled !== false}
                  onCheckedChange={(checked) => setSettings(prev => ({
                    ...prev,
                    api_config: { ...prev?.api_config, monitoring: { ...prev?.api_config?.monitoring, enabled: checked } }
                  }))}
                />
              </div>
              <div className="p-4 space-y-3">
                <div className="flex gap-0.5 bg-muted/50 p-0.5 rounded-md">
                  {[
                    { key: 'x', label: 'X', Icon: XLogo },
                    { key: 'instagram', label: 'Instagram', Icon: Instagram },
                    { key: 'facebook', label: 'Facebook', Icon: Facebook },
                    { key: 'youtube', label: 'YouTube', Icon: Youtube }
                  ].map(({ key, label, Icon }) => (
                    <button key={key} onClick={() => setMonPlatformTab(key)}
                      className={cn(
                        'flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all',
                        monPlatformTab === key
                          ? 'bg-primary text-primary-foreground shadow-md ring-1 ring-primary/30 font-semibold'
                          : 'text-muted-foreground hover:text-foreground hover:bg-muted/60'
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" /> {label}
                    </button>
                  ))}
                </div>
                <div className="space-y-1.5">
                  {[
                    { key: 'political', label: 'Political' },
                    { key: 'communal', label: 'Communal' },
                    { key: 'trouble_makers', label: 'Trouble Makers' },
                    { key: 'defamation', label: 'Defamation' },
                    { key: 'narcotics', label: 'Narcotics' },
                    { key: 'history_sheeters', label: 'History Sheeters' },
                    { key: 'others', label: 'Others' }
                  ].map(({ key, label }) => (
                    <div key={key} className="flex items-center justify-between">
                      <span className="text-xs">{label}</span>
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="text" inputMode="numeric"
                          value={Math.round((settings?.api_config?.monitoring?.frequencies?.[monPlatformTab]?.[key] ?? 0) / 60)}
                          onChange={(e) => {
                            const raw = e.target.value.replace(/[^0-9]/g, '');
                            const hrs = raw === '' ? 0 : parseInt(raw);
                            setSettings(prev => ({
                              ...prev,
                              api_config: {
                                ...prev?.api_config,
                                monitoring: {
                                  ...prev?.api_config?.monitoring,
                                  frequencies: {
                                    ...prev?.api_config?.monitoring?.frequencies,
                                    [monPlatformTab]: {
                                      ...prev?.api_config?.monitoring?.frequencies?.[monPlatformTab],
                                      [key]: hrs * 60
                                    }
                                  }
                                }
                              }
                            }));
                          }}
                          className="h-7 w-16 text-xs text-center"
                          disabled={settings?.api_config?.monitoring?.enabled === false}
                        />
                        <span className="text-[10px] text-muted-foreground">hrs</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </Card>
            )}

            {/* Risk Levels */}
            {canSeeRiskLevels && (
            <Card className="border shadow-sm">
              <div className="flex items-center gap-2 px-4 py-2.5 border-b">
                <ShieldAlert className="h-4 w-4 text-red-500" />
                <h3 className="text-sm font-semibold">Risk Levels</h3>
              </div>
              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="text-xs flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-red-500" /> High Risk
                  </Label>
                  <span className="text-[10px] text-red-500 font-medium">{settings?.risk_threshold_high ?? 70} – 100</span>
                </div>
                <Input
                  type="text" inputMode="numeric"
                  value={settings?.risk_threshold_high ?? 70}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/[^0-9]/g, '');
                    setSettings({ ...settings, risk_threshold_high: raw === '' ? 0 : parseInt(raw) });
                  }}
                  className="h-8 text-xs"
                />
                <div className="flex items-center justify-between">
                  <Label className="text-xs flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-amber-500" /> Medium Risk
                  </Label>
                  <span className="text-[10px] text-amber-500 font-medium">{settings?.risk_threshold_medium ?? 40} – {(settings?.risk_threshold_high ?? 70) - 1}</span>
                </div>
                <Input
                  type="text" inputMode="numeric"
                  value={settings?.risk_threshold_medium ?? 40}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/[^0-9]/g, '');
                    setSettings({ ...settings, risk_threshold_medium: raw === '' ? 0 : parseInt(raw) });
                  }}
                  className="h-8 text-xs"
                />
                <div className="flex items-center justify-between">
                  <Label className="text-xs flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-green-500" /> Low Risk
                  </Label>
                  <span className="text-[10px] text-green-500 font-medium">0 – {(settings?.risk_threshold_medium ?? 40) - 1}</span>
                </div>
              </div>
            </Card>
            )}

            {/* Viral Alerts */}
            {canSeeViralAlerts && (
            <Card className="border shadow-sm">
              <div className="flex items-center justify-between px-4 py-2.5 border-b">
                <div className="flex items-center gap-2">
                  <Zap className="h-4 w-4 text-purple-500" />
                  <h3 className="text-sm font-semibold">Viral Alerts</h3>
                </div>
                <Switch className="scale-90"
                  checked={settings?.velocity_alerts_enabled ?? true}
                  onCheckedChange={(checked) => setSettings({ ...settings, velocity_alerts_enabled: checked })}
                />
              </div>
              <div className="p-4">
                <div className="rounded border overflow-hidden">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-muted/30">
                        <th className="text-left font-medium px-2 py-1.5 text-muted-foreground"></th>
                        <th className="text-center font-medium px-1 py-1.5 text-green-600">Low</th>
                        <th className="text-center font-medium px-1 py-1.5 text-amber-600">Med</th>
                        <th className="text-center font-medium px-1 py-1.5 text-red-600">High</th>
                        <th className="text-center font-medium px-1 py-1.5 text-muted-foreground">Hrs</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        { platform: 'x', name: 'X', Icon: XLogo },
                        { platform: 'instagram', name: 'Instagram', Icon: Instagram },
                        { platform: 'facebook', name: 'Facebook', Icon: Facebook },
                        { platform: 'youtube', name: 'YouTube', Icon: Youtube }
                      ].map(({ platform, name, Icon }) => {
                        const t = thresholds.find(th => th.platform === platform);
                        if (!t) return null;
                        return (
                          <tr key={platform} className="border-t">
                            <td className="px-2 py-1.5">
                              <div className="flex items-center gap-1.5">
                                <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                                <span className="font-medium">{name}</span>
                              </div>
                            </td>
                            <td className="px-0.5 py-1.5">
                              <Input type="text" inputMode="numeric" value={t.low_threshold}
                                onChange={(e) => { const raw = e.target.value.replace(/[^0-9]/g, ''); updateThreshold(platform, null, 'low_threshold', raw === '' ? 0 : raw); }}
                                className="h-6 text-xs text-center px-1" />
                            </td>
                            <td className="px-0.5 py-1.5">
                              <Input type="text" inputMode="numeric" value={t.medium_threshold}
                                onChange={(e) => { const raw = e.target.value.replace(/[^0-9]/g, ''); updateThreshold(platform, null, 'medium_threshold', raw === '' ? 0 : raw); }}
                                className="h-6 text-xs text-center px-1" />
                            </td>
                            <td className="px-0.5 py-1.5">
                              <Input type="text" inputMode="numeric" value={t.high_threshold}
                                onChange={(e) => { const raw = e.target.value.replace(/[^0-9]/g, ''); updateThreshold(platform, null, 'high_threshold', raw === '' ? 0 : raw); }}
                                className="h-6 text-xs text-center px-1" />
                            </td>
                            <td className="px-0.5 py-1.5">
                              <Input type="text" inputMode="numeric" value={Math.round((t.time_window_minutes ?? 0) / 60)}
                                onChange={(e) => {
                                  const raw = e.target.value.replace(/[^0-9]/g, '');
                                  const hrs = raw === '' ? 0 : parseInt(raw);
                                  updateThreshold(platform, null, 'time_window_minutes', hrs * 60);
                                }}
                                className="h-6 text-xs text-center px-1" />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </Card>
            )}
          </div>

          {/* ── Row 2: Events Monitoring + Grievance Monitoring ── */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Events Monitoring (per-platform interval, in hours) */}
            {canSeeEventsMonitoring && (
            <Card className="border shadow-sm">
              <div className="flex items-center justify-between px-4 py-2.5 border-b">
                <div className="flex items-center gap-2">
                  <Radio className="h-4 w-4 text-amber-500" />
                  <h3 className="text-sm font-semibold">Events Monitoring</h3>
                </div>
                <Switch className="scale-90"
                  checked={settings?.api_config?.events?.enabled !== false}
                  onCheckedChange={(checked) => setSettings(prev => ({
                    ...prev,
                    api_config: { ...prev?.api_config, events: { ...prev?.api_config?.events, enabled: checked } }
                  }))}
                />
              </div>
              <div className="p-4 space-y-2">
                {[
                  { key: 'x', label: 'X', Icon: XLogo },
                  { key: 'instagram', label: 'Instagram', Icon: Instagram },
                  { key: 'facebook', label: 'Facebook', Icon: Facebook },
                  { key: 'youtube', label: 'YouTube', Icon: Youtube }
                ].map(({ key, label, Icon }) => (
                  <div key={key} className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="text-xs">{label}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Input
                        type="text" inputMode="numeric"
                        value={Math.round((settings?.api_config?.events?.[key] ?? 0) / 60)}
                        onChange={(e) => {
                          const raw = e.target.value.replace(/[^0-9]/g, '');
                          const hrs = raw === '' ? 0 : parseInt(raw);
                          setSettings(prev => ({
                            ...prev,
                            api_config: { ...prev?.api_config, events: { ...prev?.api_config?.events, [key]: hrs * 60 } }
                          }));
                        }}
                        className="h-7 w-16 text-xs text-center"
                        disabled={settings?.api_config?.events?.enabled === false}
                      />
                      <span className="text-[10px] text-muted-foreground">hrs</span>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
            )}

            {/* Grievance Monitoring (per-platform interval, in hours) */}
            {canSeeGrievanceMonitoring && (
            <Card className="border shadow-sm">
              <div className="flex items-center justify-between px-4 py-2.5 border-b">
                <div className="flex items-center gap-2">
                  <MessageSquare className="h-4 w-4 text-emerald-500" />
                  <h3 className="text-sm font-semibold">Grievance Monitoring</h3>
                </div>
                <Switch className="scale-90"
                  checked={settings?.api_config?.grievances?.enabled !== false}
                  onCheckedChange={(checked) => setSettings(prev => ({
                    ...prev,
                    api_config: { ...prev?.api_config, grievances: { ...prev?.api_config?.grievances, enabled: checked } }
                  }))}
                />
              </div>
              <div className="p-4 space-y-2">
                {[
                  { key: 'x', label: 'X', Icon: XLogo },
                  { key: 'facebook', label: 'Facebook', Icon: Facebook }
                ].map(({ key, label, Icon }) => (
                  <div key={key} className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="text-xs">{label}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Input
                        type="text" inputMode="numeric"
                        value={Math.round((settings?.api_config?.grievances?.[key] ?? 0) / 60)}
                        onChange={(e) => {
                          const raw = e.target.value.replace(/[^0-9]/g, '');
                          const hrs = raw === '' ? 0 : parseInt(raw);
                          setSettings(prev => ({
                            ...prev,
                            api_config: { ...prev?.api_config, grievances: { ...prev?.api_config?.grievances, [key]: hrs * 60 } }
                          }));
                        }}
                        className="h-7 w-16 text-xs text-center"
                        disabled={settings?.api_config?.grievances?.enabled === false}
                      />
                      <span className="text-[10px] text-muted-foreground">hrs</span>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
            )}
          </div>

          {/* Save all configuration (settings api_config + risk levels) and viral thresholds */}
          <div className="flex justify-end">
            <Button disabled={isSaving} className="px-6"
              onClick={async () => {
                setIsSaving(true);
                try { await handleSaveSettings(); await handleSaveThresholds(); }
                finally { setIsSaving(false); }
              }}>
              {isSaving ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
              {isSaving ? 'Saving...' : 'Save All Changes'}
            </Button>
          </div>
        </TabsContent>



        <TabsContent value="sources" className="mt-2">
          <Sources />
        </TabsContent>

        {/* Keywords */}
        <TabsContent value="keywords" className="space-y-4">
          <Card className="p-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Keywords</h3>
                <div className="flex gap-2">
                  <Button
                    variant="outline" size="sm" className="h-7 px-2 text-xs"
                    onClick={async () => {
                      try { await api.post('/keywords/scan'); toast.success('Scan started'); }
                      catch { toast.error('Scan failed'); }
                    }}
                  >Scan</Button>
                  {canAddKeywords && (
                  <Dialog open={dialogOpen} onOpenChange={(open) => {
                    setDialogOpen(open);
                    if (!open) { setNewKeyword({ category: 'violence', language: 'en', keyword: '' }); setTransliterationEnabled(true); setSuggestions([]); }
                  }}>
                    <DialogTrigger asChild>
                      <Button size="sm" className="h-7 px-2 text-xs"><Plus className="h-3 w-3 mr-1" /> Add</Button>
                    </DialogTrigger>
                    <DialogContent className="sm:max-w-[400px]">
                      <DialogHeader>
                        <DialogTitle className="text-base">Add Keyword</DialogTitle>
                        <DialogDescription className="text-[10px]">
                          Enter a specific keyword or phrase to monitor for potential violations.
                        </DialogDescription>
                      </DialogHeader>
                      <form onSubmit={handleAddKeyword} className="space-y-3">
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <Label className="text-xs">Category</Label>
                            <Select value={newKeyword.category} onValueChange={(v) => setNewKeyword({ ...newKeyword, category: v })}>
                              <SelectTrigger className="h-8 text-xs mt-1"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="violence">Violence</SelectItem>
                                <SelectItem value="threat">Threat</SelectItem>
                                <SelectItem value="hate">Hate</SelectItem>
                                <SelectItem value="other">Others</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          <div>
                            <Label className="text-xs">Language</Label>
                            <Select value={newKeyword.language} onValueChange={(v) => setNewKeyword({ ...newKeyword, language: v })}>
                              <SelectTrigger className="h-8 text-xs mt-1"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                {/* This client's monitoring languages, set in Super Admin. */}
                                {tenantLanguages.languages.map((l) => (
                                  <SelectItem key={l.code} value={l.code}>{l.label}</SelectItem>
                                ))}
                                <SelectItem value={WILDCARD.code}>All</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs">Keyword</Label>
                          {newKeyword.language !== 'en' && newKeyword.language !== 'all' && (
                            <div className="flex items-center gap-2 mt-1 mb-1">
                              <Switch checked={transliterationEnabled} onCheckedChange={setTransliterationEnabled} className="scale-75" />
                              <span className="text-[10px] text-muted-foreground flex items-center gap-1"><Wand2 className="h-3 w-3" /> Auto-transliterate</span>
                            </div>
                          )}
                          <div className="relative">
                            <Input name="keywordInput" value={newKeyword.keyword} onChange={handleKeywordChange} placeholder="Enter keyword" required className="h-8 text-xs" autoComplete="off" />
                            {suggestions.length > 0 && (
                              <div className="absolute z-50 w-full mt-1 bg-background border rounded-md shadow-lg">
                                {suggestions.map((s, i) => (
                                  <button key={i} type="button" onClick={() => handleSuggestionClick(s)} className="w-full text-left px-3 py-1.5 text-xs hover:bg-accent">{s}</button>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                        <Button type="submit" className="w-full h-8 text-xs">Add</Button>
                      </form>
                    </DialogContent>
                  </Dialog>
                  )}
                </div>
              </div>

              <Tabs defaultValue="violence" className="space-y-2">
                <TabsList className="h-8 p-1">
                  <TabsTrigger value="violence" className="text-xs px-3">Violence</TabsTrigger>
                  <TabsTrigger value="threat" className="text-xs px-3">Threat</TabsTrigger>
                  <TabsTrigger value="hate" className="text-xs px-3">Hate</TabsTrigger>
                  <TabsTrigger value="other" className="text-xs px-3">Others</TabsTrigger>
                </TabsList>
                {['violence', 'threat', 'hate', 'other'].map(category => {
                  const catKw = keywords.filter(k => k.category === category);
                  return (
                    <TabsContent key={category} value={category}>
                      {catKw.length === 0 ? (
                        <p className="text-xs text-muted-foreground text-center py-6">No keywords</p>
                      ) : (
                        <ScrollArea className="h-[200px]">
                          <div className="flex flex-wrap gap-2 pr-2">
                            {catKw.map(kw => (
                              <div key={kw.id} className="group inline-flex items-center gap-1.5 px-2 py-1 rounded border bg-secondary/30 text-xs">
                                <Badge variant="outline" className="text-[10px] px-1 py-0">{kw.language?.toUpperCase() || 'EN'}</Badge>
                                <span>{kw.keyword}</span>
                                <button onClick={() => handleDeleteKeyword(kw.id)} className="opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-destructive">
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </ScrollArea>
                      )}
                    </TabsContent>
                  );
                })}
              </Tabs>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="access" className="mt-2">
          <AccessManagement />
        </TabsContent>

        <TabsContent value="unrest" className="mt-2">
          <UnrestPredictor />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default Settings;