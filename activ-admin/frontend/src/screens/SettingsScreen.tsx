import { type FormEvent, useEffect, useState } from 'react';
import { AdminApi, type AdminSettingsProfile } from '../apiClient';
import { formatIndiaDateTime } from '../utils/indiaDate';

export default function SettingsScreen() {
  const [profile, setProfile] = useState<AdminSettingsProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Profile & Preferences form
  const [name, setName] = useState('');
  const [emailNotifications, setEmailNotifications] = useState(true);
  const [darkMode, setDarkMode] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Change password form
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordFeedback, setPasswordFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Sessions
  const [revokingSessions, setRevokingSessions] = useState(false);
  const [sessionFeedback, setSessionFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    loadProfile();
  }, []);

  const loadProfile = async () => {
    try {
      setLoading(true);
      setLoadError(null);
      const res = await AdminApi.getSettingsProfile();
      setProfile(res);
      setName(res.name || '');
      setEmailNotifications(res.preferences?.emailNotifications ?? true);
      setDarkMode(res.preferences?.darkMode ?? true);
    } catch (e: any) {
      setLoadError(e?.message || 'Failed to load admin profile');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setProfileFeedback(null);
    try {
      setSavingProfile(true);
      const updated = await AdminApi.updateSettingsProfile({
        name: name.trim(),
        preferences: {
          emailNotifications,
          darkMode,
        },
      });
      setProfile(updated);
      setName(updated.name || '');
      setProfileFeedback({ type: 'success', message: 'Profile and preferences saved.' });
    } catch (e: any) {
      setProfileFeedback({ type: 'error', message: e?.message || 'Failed to save settings' });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordFeedback(null);

    if (newPassword.length < 8) {
      setPasswordFeedback({ type: 'error', message: 'New password must be at least 8 characters.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordFeedback({ type: 'error', message: 'New password and confirmation do not match.' });
      return;
    }

    try {
      setSavingPassword(true);
      const res = await AdminApi.changeSettingsPassword({
        currentPassword,
        newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordFeedback({
        type: 'success',
        message: `Password updated. ${res.revokedOtherSessions} other session(s) signed out.`,
      });
      loadProfile();
    } catch (e: any) {
      setPasswordFeedback({ type: 'error', message: e?.message || 'Failed to update password' });
    } finally {
      setSavingPassword(false);
    }
  };

  const handleRevokeOtherSessions = async () => {
    setSessionFeedback(null);
    try {
      setRevokingSessions(true);
      const res = await AdminApi.revokeOtherSessions();
      setSessionFeedback({
        type: 'success',
        message: `Signed out ${res.revokedCount} other session(s).`,
      });
      loadProfile();
    } catch (e: any) {
      setSessionFeedback({ type: 'error', message: e?.message || 'Failed to revoke sessions' });
    } finally {
      setRevokingSessions(false);
    }
  };

  const fallbackEmail = localStorage.getItem('admin_email') || '—';

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p style={{ color: 'var(--text-muted)' }}>Manage your admin profile, preferences, and security</p>
        </div>
        <button className="btn" type="button" onClick={loadProfile} disabled={loading}>
          Refresh
        </button>
      </div>

      {loadError && (
        <div
          className="glass-card"
          style={{
            padding: '12px 16px',
            marginBottom: '20px',
            color: 'var(--danger)',
            borderColor: 'var(--danger)',
          }}
        >
          {loadError}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
          gap: '20px',
          alignItems: 'start',
        }}
      >
        {/* Profile & Preferences */}
        <form onSubmit={handleSaveProfile} className="glass-card" style={{ padding: '24px' }}>
          <h2 style={{ fontSize: '20px', marginBottom: '20px' }}>Admin Profile</h2>

          {loading && !profile ? (
            <div style={{ padding: '24px 0', color: 'var(--text-muted)' }}>Loading profile...</div>
          ) : (
            <>
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', marginBottom: '6px', fontWeight: 500, fontSize: '14px' }}>
                  Display Name
                </label>
                <input
                  className="input-control"
                  type="text"
                  placeholder="Admin name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', marginBottom: '6px', fontWeight: 500, fontSize: '14px' }}>
                  Email Address
                </label>
                <input
                  className="input-control"
                  type="email"
                  value={profile?.email || fallbackEmail}
                  disabled
                />
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '12px',
                  marginBottom: '16px',
                }}
              >
                <div>
                  <label style={{ display: 'block', marginBottom: '6px', fontWeight: 500, fontSize: '14px' }}>
                    Role
                  </label>
                  <input className="input-control" type="text" value={profile?.role || 'ADMIN'} disabled />
                </div>
                <div>
                  <label style={{ display: 'block', marginBottom: '6px', fontWeight: 500, fontSize: '14px' }}>
                    Status
                  </label>
                  <input className="input-control" type="text" value={profile?.status || 'ACTIVE'} disabled />
                </div>
              </div>

              {profile?.updatedAt && (
                <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '16px' }}>
                  Last updated: {formatIndiaDateTime(profile.updatedAt)}
                </div>
              )}

              <hr className="settings-divider" />

              <h2 style={{ fontSize: '18px', marginBottom: '16px' }}>Preferences</h2>
              <div className="setting-row">
                <input
                  type="checkbox"
                  id="notif"
                  checked={emailNotifications}
                  onChange={(e) => setEmailNotifications(e.target.checked)}
                />
                <label htmlFor="notif" style={{ fontWeight: 500 }}>
                  Receive Email Notifications
                </label>
              </div>
              <div className="setting-row">
                <input
                  type="checkbox"
                  id="dark"
                  checked={darkMode}
                  onChange={(e) => setDarkMode(e.target.checked)}
                />
                <label htmlFor="dark" style={{ fontWeight: 500 }}>
                  Dark Mode
                </label>
              </div>

              {profileFeedback && (
                <div
                  style={{
                    marginTop: '14px',
                    fontSize: '13px',
                    color: profileFeedback.type === 'success' ? 'var(--success)' : 'var(--danger)',
                  }}
                >
                  {profileFeedback.message}
                </div>
              )}

              <button className="btn btn-primary" type="submit" style={{ marginTop: '20px' }} disabled={savingProfile}>
                {savingProfile ? 'Saving...' : 'Save Changes'}
              </button>
            </>
          )}
        </form>

        {/* Security & Sessions */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <form onSubmit={handleChangePassword} className="glass-card" style={{ padding: '24px' }}>
            <h2 style={{ fontSize: '20px', marginBottom: '16px' }}>Change Password</h2>

            <div style={{ marginBottom: '14px' }}>
              <label style={{ display: 'block', marginBottom: '6px', fontWeight: 500, fontSize: '14px' }}>
                Current Password
              </label>
              <input
                className="input-control"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
                minLength={8}
              />
            </div>

            <div style={{ marginBottom: '14px' }}>
              <label style={{ display: 'block', marginBottom: '6px', fontWeight: 500, fontSize: '14px' }}>
                New Password
              </label>
              <input
                className="input-control"
                type="password"
                placeholder="Minimum 8 characters"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                minLength={8}
              />
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', marginBottom: '6px', fontWeight: 500, fontSize: '14px' }}>
                Confirm New Password
              </label>
              <input
                className="input-control"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={8}
              />
            </div>

            {passwordFeedback && (
              <div
                style={{
                  marginBottom: '14px',
                  fontSize: '13px',
                  color: passwordFeedback.type === 'success' ? 'var(--success)' : 'var(--danger)',
                }}
              >
                {passwordFeedback.message}
              </div>
            )}

            <button className="btn btn-primary" type="submit" disabled={savingPassword}>
              {savingPassword ? 'Updating...' : 'Update Password'}
            </button>
          </form>

          <div className="glass-card" style={{ padding: '24px' }}>
            <h2 style={{ fontSize: '20px', marginBottom: '8px' }}>Active Sessions</h2>
            <p style={{ color: 'var(--text-muted)', fontSize: '14px', marginBottom: '16px' }}>
              You currently have <strong>{profile?.activeSessions ?? '—'}</strong> active session(s) on this account.
            </p>

            {sessionFeedback && (
              <div
                style={{
                  marginBottom: '14px',
                  fontSize: '13px',
                  color: sessionFeedback.type === 'success' ? 'var(--success)' : 'var(--danger)',
                }}
              >
                {sessionFeedback.message}
              </div>
            )}

            <button
              className="btn"
              type="button"
              onClick={handleRevokeOtherSessions}
              disabled={revokingSessions}
            >
              {revokingSessions ? 'Signing out...' : 'Sign Out Other Devices'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
