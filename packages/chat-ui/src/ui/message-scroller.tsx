"use client";

import { ArrowDown } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "./utils";

export interface MessageScrollerHandle {
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  isNearBottom: () => boolean;
}

export interface MessageScrollerProps
  extends Omit<ComponentProps<"div">, "children" | "ref"> {
  children: ReactNode;
  /**
   * 首条消息 id：变化且新旧均非空时视为「前面插入了更早消息」（prepend），
   * 按高度差补偿 scrollTop 保持当前阅读位置；否则若原本在底部则自动跟随新消息滚到底。
   */
  firstItemId?: string | null;
  /** 是否还有更早消息；为 true 且滚到顶部附近时触发 onLoadMore。 */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  /** 距底部小于该像素值视为「在底部」（自动跟随）。 */
  nearBottomThreshold?: number;
  /** 列表头部（如「加载更早消息…」指示）。 */
  header?: ReactNode;
  ref?: Ref<MessageScrollerHandle>;
}

interface ScrollState {
  scrollHeight: number;
  scrollTop: number;
  firstItemId: string | null | undefined;
  nearBottom: boolean;
}

/**
 * shadcn 风格 MessageScroller（vendor 进 chat-ui）：
 * 可滚动消息列表 + 新消息自动跟随 + prepend 保滚动位置 + 顶部触底加载更早 + 回到底部按钮。
 */
function MessageScroller({
  children,
  firstItemId,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  nearBottomThreshold = 48,
  header,
  className,
  ref,
  ...props
}: MessageScrollerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<ScrollState>({
    scrollHeight: 0,
    scrollTop: 0,
    firstItemId: undefined,
    nearBottom: true,
  });
  const [showScrollDown, setShowScrollDown] = useState(false);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    el.scrollTo({ top: el.scrollHeight, behavior });
    stateRef.current.nearBottom = true;
    setShowScrollDown(false);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      scrollToBottom,
      isNearBottom: () => stateRef.current.nearBottom,
    }),
    [scrollToBottom],
  );

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    const nearBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight <= nearBottomThreshold;
    stateRef.current.scrollTop = el.scrollTop;
    stateRef.current.scrollHeight = el.scrollHeight;
    stateRef.current.nearBottom = nearBottom;
    setShowScrollDown(!nearBottom);
    if (el.scrollTop <= 60 && hasMore && !loadingMore && onLoadMore) {
      onLoadMore();
    }
  }, [hasMore, loadingMore, nearBottomThreshold, onLoadMore]);

  // 每次提交后：prepend 保位置；原本在底部则跟到底部。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    const previous = stateRef.current;
    const nextFirst = firstItemId ?? null;
    const prepended =
      previous.firstItemId !== undefined &&
      previous.firstItemId !== null &&
      nextFirst !== null &&
      nextFirst !== previous.firstItemId;
    if (prepended) {
      el.scrollTop =
        el.scrollHeight - previous.scrollHeight + previous.scrollTop;
    } else if (previous.nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
    const nearBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight <= nearBottomThreshold;
    stateRef.current = {
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      firstItemId: nextFirst,
      nearBottom,
    };
    setShowScrollDown(!nearBottom);
  });

  return (
    <div
      className={cn("relative flex min-h-0 flex-1 flex-col", className)}
      data-slot="message-scroller"
    >
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2"
        data-slot="message-scroller-viewport"
        onScroll={handleScroll}
        ref={scrollRef}
        {...props}
      >
        {header}
        {children}
      </div>
      {showScrollDown && (
        <button
          aria-label="回到底部"
          className="absolute right-3 bottom-2 flex size-8 items-center justify-center rounded-full border border-neutral-700 bg-neutral-900 text-neutral-300 shadow-md transition-colors hover:text-white"
          onClick={() => scrollToBottom("smooth")}
          type="button"
        >
          <ArrowDown size={16} />
        </button>
      )}
    </div>
  );
}

export { MessageScroller };
