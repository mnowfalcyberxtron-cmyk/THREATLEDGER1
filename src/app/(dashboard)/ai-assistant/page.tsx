'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  Bot,
  Send,
  Sparkles,
  Clock,
  ShieldAlert,
  Users2,
  FileText,
  RefreshCw,
  Cpu,
} from 'lucide-react';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  meta?: {
    model?: string;
    keyUsed?: string;
  };
}

const QUICK_PROMPTS = [
  {
    label: 'Team Workload & Status',
    prompt: 'What is each person working on right now? Give the status of all assignments per analyst.',
    icon: Users2,
  },
  {
    label: 'Overdue vs. On-Time',
    prompt: 'Who exceeded their deadlines and who is completing their work on time?',
    icon: Clock,
  },
  {
    label: 'Threat Actors, CVEs & Malware',
    prompt: 'Analyze our threat actors, their categories/sectors, exploited CVEs, malware/tools, and MITRE ATT&CK techniques.',
    icon: ShieldAlert,
  },
  {
    label: 'Audit Logs & Sync Health',
    prompt: 'Summarize recent audit logs, assignment events, report submissions, and feed synchronization health.',
    icon: FileText,
  },
  {
    label: 'Executive SOC Briefing',
    prompt: 'Generate a concise Executive SOC Briefing covering team deadlines, newly emerged ransomware groups this month, top targeted sectors/countries, and operational risks.',
    icon: Sparkles,
  },
];

export default function AICopilotPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const sendPrompt = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || loading) return;

    const nextHistory = [...messages];
    setMessages((prev) => [...prev, { role: 'user', content: trimmed }]);
    setInput('');
    setError(null);
    setLoading(true);

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: trimmed,
          mode: 'CHAT',
          history: nextHistory.slice(-8).map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to get AI response');
      } else {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: data.reply,
            meta: { model: data.model, keyUsed: data.keyUsed },
          },
        ]);
      }
    } catch {
      setError('Network error communicating with ThreatLedger AI Copilot.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col h-[calc(100vh-7.5rem)] space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800 shrink-0">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-400 mb-1">
            <Bot className="w-4 h-4" />
            Groq Live Intelligence & Operations Analyst
          </div>
          <h1 className="text-2xl font-extrabold text-white tracking-tight">ThreatLedger AI Copilot</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Ask about analyst workloads, overdue vs. timely deadlines, audit logs, threat actors, CVEs, malware, and MITRE ATT&CK techniques.
          </p>
        </div>

        {messages.length > 0 && (
          <button
            onClick={() => {
              setMessages([]);
              setError(null);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-semibold text-slate-300 self-start sm:self-auto"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>New Conversation</span>
          </button>
        )}
      </div>

      {/* Quick Prompts */}
      <div className="flex flex-wrap gap-2 shrink-0">
        {QUICK_PROMPTS.map((q) => {
          const Icon = q.icon;
          return (
            <button
              key={q.label}
              onClick={() => sendPrompt(q.prompt)}
              disabled={loading}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0a101f] hover:bg-slate-900 border border-slate-800 hover:border-emerald-500/40 text-xs font-semibold text-slate-200 transition-colors disabled:opacity-50"
            >
              <Icon className="w-3.5 h-3.5 text-emerald-400" />
              <span>{q.label}</span>
            </button>
          );
        })}
      </div>

      {/* Chat Transcript */}
      <div className="flex-1 overflow-y-auto rounded-xl bg-[#0a101f] border border-slate-800 p-5 space-y-4">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-lg mx-auto space-y-3 text-slate-400">
            <div className="p-3 rounded-full bg-emerald-950/50 border border-emerald-500/30 text-emerald-400">
              <Sparkles className="w-6 h-6" />
            </div>
            <h2 className="text-sm font-bold text-white">Live Database & Log Intelligence Ready</h2>
            <p className="text-xs leading-relaxed">
              Click any quick prompt above or ask a custom question below (for example: <em>&ldquo;Who exceeded their deadline?&rdquo;</em>, <em>&ldquo;What is Nowfal working on?&rdquo;</em>, or <em>&ldquo;Analyze silentransomgroup CVEs, malware and MITRE techniques&rdquo;</em>).
            </p>
          </div>
        ) : (
          messages.map((m, idx) => (
            <div
              key={idx}
              className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-3xl rounded-xl px-4 py-3 text-xs leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-100'
                    : 'bg-slate-900/80 border border-slate-800 text-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-4 mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <span>{m.role === 'user' ? 'You' : 'ThreatLedger AI'}</span>
                  {m.meta?.model && (
                    <span className="inline-flex items-center gap-1 text-emerald-400 font-mono normal-case">
                      <Cpu className="w-3 h-3" />
                      {m.meta.model} ({m.meta.keyUsed})
                    </span>
                  )}
                </div>
                <div className="whitespace-pre-wrap font-sans">{m.content}</div>
              </div>
            </div>
          ))
        )}

        {loading && (
          <div className="flex justify-start">
            <div className="rounded-xl px-4 py-3 bg-slate-900/80 border border-slate-800 text-xs text-emerald-400 flex items-center gap-2">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span>Querying live PostgreSQL data & generating Groq analysis...</span>
            </div>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 text-rose-300 text-xs">
            {error}
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendPrompt(input);
        }}
        className="flex items-center gap-2 shrink-0"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about any analyst's status, overdue deadlines, logs, threat actor CVEs, malware, or MITRE techniques..."
          className="flex-1 px-4 py-3 rounded-xl bg-[#0a101f] border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-2 disabled:opacity-50 transition-colors"
        >
          <Send className="w-4 h-4" />
          <span>Ask AI</span>
        </button>
      </form>
    </div>
  );
}
