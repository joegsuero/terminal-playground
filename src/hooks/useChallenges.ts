import { useState, useCallback } from 'react';

export interface Challenge {
  id: string;
  title: string;
  description: string;
  difficulty: 'easy' | 'medium' | 'hard';
  commands: string[];
  hints: string[];
  completed: boolean;
}

export const DAILY_CHALLENGES: Challenge[] = [
  {
    id: 'challenge-1',
    title: 'Basic Navigation',
    description: 'Navigate to /home/user/Documents and list its contents',
    difficulty: 'easy',
    commands: ['cd /home/user/Documents', 'ls'],
    hints: [
      'Use cd to change directory',
      'The full path is /home/user/Documents',
      'Use ls to see the contents',
    ],
    completed: false,
  },
  {
    id: 'challenge-2',
    title: 'File Creator',
    description: 'Create a file named "test.txt" containing "Hello World"',
    difficulty: 'easy',
    commands: ['echo "Hello World" > test.txt', 'cat test.txt'],
    hints: [
      'Use echo to print text',
      'The > operator redirects output to a file',
      'Check the contents with cat',
    ],
    completed: false,
  },
  {
    id: 'challenge-3',
    title: 'Pattern Hunter',
    description: 'Find every line containing "error" in a log file',
    difficulty: 'medium',
    commands: ['grep "error" logfile.txt'],
    hints: [
      'grep searches for patterns in files',
      'The format is: grep "pattern" file',
      'Create a test log file first',
    ],
    completed: false,
  },
  {
    id: 'challenge-4',
    title: 'Pipe Master',
    description: 'List every file and count them using pipes',
    difficulty: 'medium',
    commands: ['ls -la | wc -l'],
    hints: [
      'The pipe | connects commands',
      'ls -la lists every file with details',
      'wc -l counts lines',
    ],
    completed: false,
  },
  {
    id: 'challenge-5',
    title: 'Total Organization',
    description: 'Create a directory structure and move files into it',
    difficulty: 'hard',
    commands: [
      'mkdir -p projects/web',
      'touch index.html style.css script.js',
      'mv *.html projects/web/',
      'mv *.css projects/web/',
      'mv *.js projects/web/',
    ],
    hints: [
      'mkdir -p creates nested directories',
      'touch creates multiple files at once',
      'mv moves files, and accepts wildcards',
      'Wildcards like *.html match by pattern',
    ],
    completed: false,
  },
];

export const useChallenges = () => {
  const [challenges, setChallenges] = useState<Challenge[]>(() => {
    const stored = localStorage.getItem('terminal-challenges');
    if (stored) {
      return JSON.parse(stored);
    }
    return DAILY_CHALLENGES.map(c => ({ ...c, completed: false }));
  });

  const [currentChallengeIndex, setCurrentChallengeIndex] = useState<number>(0);
  const [showHint, setShowHint] = useState<boolean>(false);
  const [hintIndex, setHintIndex] = useState<number>(0);

  const saveChallenges = useCallback((newChallenges: Challenge[]) => {
    localStorage.setItem('terminal-challenges', JSON.stringify(newChallenges));
    setChallenges(newChallenges);
  }, []);

  const completeChallenge = useCallback((challengeId: string) => {
    setChallenges(prev => {
      const updated = prev.map(challenge =>
        challenge.id === challengeId
          ? { ...challenge, completed: true }
          : challenge
      );
      localStorage.setItem('terminal-challenges', JSON.stringify(updated));
      return updated;
    });
  }, []);

  const isChallengeCompleted = useCallback((challengeId: string): boolean => {
    const challenge = challenges.find(c => c.id === challengeId);
    return challenge?.completed || false;
  }, [challenges]);

  const getCurrentChallenge = useCallback((): Challenge | null => {
    return challenges[currentChallengeIndex] || null;
  }, [challenges, currentChallengeIndex]);

  const nextChallenge = useCallback(() => {
    setCurrentChallengeIndex(prev => 
      prev < challenges.length - 1 ? prev + 1 : prev
    );
    setShowHint(false);
    setHintIndex(0);
  }, [challenges.length]);

  const previousChallenge = useCallback(() => {
    setCurrentChallengeIndex(prev => prev > 0 ? prev - 1 : prev);
    setShowHint(false);
    setHintIndex(0);
  }, []);

  const showNextHint = useCallback(() => {
    const current = challenges[currentChallengeIndex];
    if (current && hintIndex < current.hints.length - 1) {
      setHintIndex(prev => prev + 1);
      setShowHint(true);
    } else if (current) {
      setShowHint(true);
    }
  }, [challenges, currentChallengeIndex, hintIndex]);

  const resetChallenges = useCallback(() => {
    const reset = DAILY_CHALLENGES.map(c => ({ ...c, completed: false }));
    saveChallenges(reset);
    setCurrentChallengeIndex(0);
    setShowHint(false);
    setHintIndex(0);
  }, [saveChallenges]);

  const getCompletedCount = useCallback((): number => {
    return challenges.filter(c => c.completed).length;
  }, [challenges]);

  const getTotalCount = useCallback((): number => {
    return challenges.length;
  }, [challenges]);

  const getProgressPercentage = useCallback((): number => {
    return (getCompletedCount() / getTotalCount()) * 100;
  }, [getCompletedCount, getTotalCount]);

  return {
    challenges,
    currentChallengeIndex,
    getCurrentChallenge,
    nextChallenge,
    previousChallenge,
    completeChallenge,
    isChallengeCompleted,
    showHint,
    showNextHint,
    hintIndex,
    resetChallenges,
    getCompletedCount,
    getTotalCount,
    getProgressPercentage,
  };
};
