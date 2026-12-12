import React, { lazy, Suspense, useEffect, useState } from 'react';
import SmartTimer from './components/SmartTimer';
import Sidebar from './components/layout/Sidebar';
import ErrorBoundary from './components/ErrorBoundary';
import { isSupabaseConfigured, supabase } from './lib/supabaseClient';
import { authService } from './lib/authService';
import { invertAlgorithm } from './utils/cubeSimulator';

const AlgoTrainer = lazy(() => import('./components/AlgoTrainer'));
const AlgoTeacher = lazy(() => import('./components/AlgoTeacher'));
const AuthModal = lazy(() => import('./components/AuthModal'));
const ResetPassword = lazy(() => import('./components/ResetPassword'));

function App() {
  const [activeTab, setActiveTab] = useState('timer'); // 'timer' | 'trainer' | 'teacher'
  const [practiceCase, setPracticeCase] = useState(null);
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  if (window.location.pathname === '/reset-password') {
    return (
      <Suspense fallback={<div className="p-8 text-center text-sm text-[var(--text-secondary)]">Loading...</div>}>
        <ResetPassword />
      </Suspense>
    );
  }

  useEffect(() => {
    let isMounted = true;

    authService.getSession().then((currSession) => {
      if (isMounted && currSession) {
        setSession(currSession);
        if (currSession.user?.user_metadata?.username) {
          setProfile({ username: currSession.user.user_metadata.username, id: currSession.user.id });
        }
      }
    });

    const sub = authService.onAuthStateChange((_event, nextSession) => {
      if (isMounted) {
        setSession(nextSession);
        if (nextSession?.user?.user_metadata?.username) {
          setProfile({ username: nextSession.user.user_metadata.username, id: nextSession.user.id });
        } else if (!nextSession) {
          setProfile(null);
        }
      }
    });

    return () => {
      isMounted = false;
      sub.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !session?.user) {
      return;
    }

    let isMounted = true;

    const loadProfile = async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, username')
        .eq('id', session.user.id)
        .maybeSingle();

      if (!isMounted) return;

      if (error) {
        console.warn('Unable to load profile:', error);
        return;
      }

      if (data) {
        setProfile(data);
      }
    };

    loadProfile();

    return () => {
      isMounted = false;
    };
  }, [session]);

  const handleSignOut = async () => {
    await authService.signOut();
    setSession(null);
    setProfile(null);
  };

  return (
    <div className="app-shell">
      <Sidebar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        session={session}
        profile={profile}
        onOpenAuth={() => setAuthModalOpen(true)}
        onSignOut={session ? handleSignOut : null}
      />

      <div className="app-content">
        {activeTab === 'timer' && (
          <ErrorBoundary>
            <SmartTimer
              session={session}
              practiceCase={practiceCase}
              onExitPractice={() => setPracticeCase(null)}
              onOpenAuth={() => setAuthModalOpen(true)}
            />
          </ErrorBoundary>
        )}
        {activeTab === 'trainer' && (
          <div className="teacher-page">
            <Suspense fallback={<div className="p-8 text-center text-sm text-[var(--text-secondary)]">Loading trainer...</div>}>
              <AlgoTrainer
                onSendToMainTimer={(caseObj) => {
                  setPracticeCase({
                    name: caseObj.name,
                    category: caseObj.category,
                    notation: caseObj.notation,
                    setupScramble: invertAlgorithm(caseObj.notation),
                  });
                  setActiveTab('timer');
                }}
              />
            </Suspense>
          </div>
        )}
        {activeTab === 'teacher' && (
          <div className="teacher-page">
            <Suspense fallback={<div className="p-8 text-center text-sm text-[var(--text-secondary)]">Loading teacher...</div>}>
              <AlgoTeacher
                onStartPractice={(caseObj) => {
                  setPracticeCase(caseObj);
                  setActiveTab('timer');
                }}
                onOpenTrainer={() => setActiveTab('trainer')}
              />
            </Suspense>
          </div>
        )}
      </div>

      {/* Cloud Authentication Modal (Google OAuth & Email/Password) */}
      {authModalOpen && (
        <Suspense fallback={null}>
          <AuthModal
            isOpen={authModalOpen}
            onClose={() => setAuthModalOpen(false)}
            session={session}
            profile={profile}
            onProfileSaved={setProfile}
          />
        </Suspense>
      )}
    </div>
  );
}

export default App;
