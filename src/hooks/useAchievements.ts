import { useState, useEffect } from 'react';

export interface Achievement {
  id: string;
  title: string;
  description: string;
  icon: string;
  unlocked: boolean;
  unlockDate?: Date;
}

export const ACHIEVEMENTS: Achievement[] = [
  {
    id: 'first-command',
    title: 'First Steps',
    description: 'Run your first command',
    icon: '🎯',
    unlocked: false,
  },
  {
    id: 'file-master',
    title: 'File Master',
    description: 'Create, edit and delete 10 files',
    icon: '📁',
    unlocked: false,
  },
  {
    id: 'directory-explorer',
    title: 'Explorer',
    description: 'Navigate 5 different directories',
    icon: '🗺️',
    unlocked: false,
  },
  {
    id: 'grep-wizard',
    title: 'Grep Wizard',
    description: 'Use grep successfully 5 times',
    icon: '🔍',
    unlocked: false,
  },
  {
    id: 'pipe-master',
    title: 'Pipe Master',
    description: 'Use pipes (|) in a command',
    icon: '🔗',
    unlocked: false,
  },
  {
    id: 'docker-captain',
    title: 'Docker Captain',
    description: 'Manage Docker containers',
    icon: '🐳',
    unlocked: false,
  },
  {
    id: 'vim-user',
    title: 'Vim User',
    description: 'Open a file with vim',
    icon: '📝',
    unlocked: false,
  },
  {
    id: 'help-seeker',
    title: 'Help Seeker',
    description: 'Use the help or man command',
    icon: '❓',
    unlocked: false,
  },
  {
    id: 'clear-freak',
    title: 'Clean Sweep',
    description: 'Clear the terminal 10 times',
    icon: '🧹',
    unlocked: false,
  },
  {
    id: 'linux-zen',
    title: 'Linux Zen',
    description: 'Complete every Linux lesson',
    icon: '🧘',
    unlocked: false,
  },
];

export const useAchievements = () => {
  const [achievements, setAchievements] = useState<Achievement[]>(() => {
    const stored = localStorage.getItem('terminal-achievements');
    if (stored) {
      return JSON.parse(stored);
    }
    return ACHIEVEMENTS;
  });

  const [streak, setStreak] = useState<number>(() => {
    const stored = localStorage.getItem('terminal-streak');
    return stored ? parseInt(stored, 10) : 0;
  });

  const [lastVisit, setLastVisit] = useState<string>(() => {
    const stored = localStorage.getItem('terminal-last-visit');
    return stored || '';
  });

  useEffect(() => {
    localStorage.setItem('terminal-achievements', JSON.stringify(achievements));
  }, [achievements]);

  useEffect(() => {
    localStorage.setItem('terminal-streak', streak.toString());
  }, [streak]);

  useEffect(() => {
    localStorage.setItem('terminal-last-visit', lastVisit);
  }, [lastVisit]);

  const unlockAchievement = (id: string) => {
    setAchievements(prev => 
      prev.map(achievement => 
        achievement.id === id && !achievement.unlocked
          ? { ...achievement, unlocked: true, unlockDate: new Date() }
          : achievement
      )
    );
  };

  const checkAchievement = (id: string): boolean => {
    const achievement = achievements.find(a => a.id === id);
    return achievement?.unlocked || false;
  };

  const updateStreak = () => {
    const today = new Date().toDateString();
    const yesterday = new Date(Date.now() - 86400000).toDateString();
    
    if (lastVisit === today) {
      // Already visited today
      return;
    } else if (lastVisit === yesterday) {
      // Consecutive day
      setStreak(prev => prev + 1);
    } else {
      // Streak broken
      setStreak(1);
    }
    
    setLastVisit(today);
  };

  const getUnlockedCount = (): number => {
    return achievements.filter(a => a.unlocked).length;
  };

  const getTotalCount = (): number => {
    return achievements.length;
  };

  const getProgressPercentage = (): number => {
    return (getUnlockedCount() / getTotalCount()) * 100;
  };

  return {
    achievements,
    streak,
    unlockAchievement,
    checkAchievement,
    updateStreak,
    getUnlockedCount,
    getTotalCount,
    getProgressPercentage,
  };
};
