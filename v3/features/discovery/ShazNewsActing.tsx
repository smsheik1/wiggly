"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ExternalLink } from "lucide-react";
import Link from "next/link";
import gta from "@/public/format-repositories/shaz-news-v1/goldens/gta-pregnancy-test/acting.json";
import sonic from "@/public/format-repositories/shaz-news-v1/goldens/sonic-evangelion/acting.json";
import type { DiscoveryEntry } from "./types";

// The hero already plays the GTA story, so this player opens on the other one.
const stories = [
  { id: "shaz-news-sonic-evangelion", tab: "Sonic", acting: sonic },
  { id: "shaz-news-gta-pregnancy-test", tab: "GTA 6", acting: gta },
];

const clock = (seconds: number) => `0:${String(Math.floor(seconds)).padStart(2, "0")}`;

export function ShazNewsActing({ entries }: { entries: DiscoveryEntry[] }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const [storyIndex, setStoryIndex] = useState(0);
  const [activeLine, setActiveLine] = useState(0);
  const story = stories[storyIndex]!;
  const { lines, source } = story.acting;
  const entry = entries.find(({ id }) => id === story.id);

  useEffect(() => {
    // Scroll the list itself, never the page.
    const list = listRef.current;
    const row = list?.children[activeLine] as HTMLElement | undefined;
    if (list && row) list.scrollTo({ top: row.offsetTop - list.clientHeight / 3 });
  }, [activeLine, storyIndex]);

  if (!entry || entry.media.kind !== "video") return null;

  function chooseStory(index: number) {
    setStoryIndex(index);
    setActiveLine(0);
  }

  function playFrom(index: number) {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = lines[index]!.seconds;
    setActiveLine(index);
    // The browser may refuse to start playback; the visible controls still work.
    video.play().catch(() => {});
  }

  return (
    <section
      id="examples"
      aria-labelledby="examples-title"
      className="scroll-mt-6 border-y-2 border-[#080817] bg-[#ffd9e9] px-4 py-12 sm:px-7 sm:py-16"
    >
      <div className="mx-auto max-w-[980px]">
        <h2
          id="examples-title"
          className="text-[clamp(38px,7vw,72px)] font-black leading-[0.92] tracking-[-0.04em]"
        >
          Watch him act it out.
        </h2>
        <p className="mt-4 max-w-2xl text-lg font-bold leading-7 text-[#424254]">
          Shaz changes how he feels on every phrase. Play it with sound, or pick
          a line to jump to it.
        </p>

        <div className="mt-6 flex flex-wrap gap-3" role="group" aria-label="Choose a story">
          {stories.map(({ id, tab }, index) => (
            <button
              key={id}
              type="button"
              aria-pressed={index === storyIndex}
              onClick={() => chooseStory(index)}
              className={`min-h-11 rounded-md border-2 border-[#080817] px-5 text-sm font-black ${
                index === storyIndex ? "bg-[#080817] text-white" : "bg-white"
              }`}
            >
              <span className="font-black">{tab}</span>
            </button>
          ))}
        </div>

        <div className="mt-5 grid gap-5 md:grid-cols-[300px_minmax(0,1fr)]">
          <video
            key={story.id}
            ref={videoRef}
            src={entry.media.src}
            poster={entry.media.poster}
            controls
            playsInline
            preload="metadata"
            aria-label={entry.title}
            onTimeUpdate={(event) => {
              const now = event.currentTarget.currentTime + 0.05;
              setActiveLine(Math.max(0, lines.findLastIndex(({ seconds }) => seconds <= now)));
            }}
            className="mx-auto aspect-[9/16] w-[180px] rounded-lg border-2 border-[#080817] bg-[#080817] shadow-[6px_6px_0_#080817] md:w-full"
          />

          <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border-2 border-[#080817] bg-white shadow-[6px_6px_0_#080817]">
            <h3 className="border-b-2 border-[#080817] px-4 py-3 text-lg font-black leading-tight">
              {entry.title}
            </h3>
            <ol
              ref={listRef}
              className="relative h-[260px] overflow-y-auto motion-safe:scroll-smooth md:h-0 md:min-h-[400px] md:grow"
            >
              {lines.map((line, index) => (
                <li key={line.seconds} className="border-b border-[#c9ced9] last:border-b-0">
                  <button
                    type="button"
                    aria-current={index === activeLine ? "true" : undefined}
                    onClick={() => playFrom(index)}
                    className={`grid w-full grid-cols-[40px_minmax(0,1fr)] gap-x-2 px-4 py-3 text-left ${
                      index === activeLine ? "bg-[#c9ff55]" : "hover:bg-[#f5f1e8]"
                    }`}
                  >
                    <span className="pt-0.5 text-xs font-bold tabular-nums text-[#424254]">
                      {clock(line.seconds)}
                    </span>
                    <span>
                      <span className="block text-base font-black leading-snug">
                        “{line.words}”
                      </span>
                      <span className="mt-1 block text-sm font-bold leading-5 text-[#424254]">
                        {line.doing}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-x-6 gap-y-2 border-t-2 border-[#080817] px-4 py-3 text-sm font-black">
              <a
                href={source}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 underline underline-offset-4"
              >
                Read the real story
                <ExternalLink className="size-4" aria-hidden="true" />
              </a>
              <Link
                href={`/s/${entry.id}`}
                className="inline-flex items-center gap-2 underline underline-offset-4"
              >
                Open the video
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
