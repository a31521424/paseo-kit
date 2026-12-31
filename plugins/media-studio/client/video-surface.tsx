import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { RemoteVideo } from "./remote-video";
import { videoPage, type PageEvent } from "./video-page";
import { H264_TYPE, WebVideoSurface, isWeb, supportsStreaming, type VideoLike } from "./web";

/** Whether this client can play media: in the page itself, or in a frame on iOS and Android. */
export const canPlay = isWeb ? supportsStreaming() : HtmlFrame !== undefined;

const PAGE = videoPage(H264_TYPE);

export interface VideoSurfaceProps {
  /** The video once it can take commands, and null when it goes away. */
  onElement(video: VideoLike | null): void;
  /** Web only: keeps the element out of sight, for files without a picture. */
  hidden?: boolean;
  /** iOS and Android: a tap on the picture. On the web the player puts its own button on top. */
  onTap(): void;
  /** iOS and Android: this device's WebView cannot stream media. */
  onUnsupported(): void;
}

/** The picture: a `<video>` element, or on iOS and Android a frame with one inside. */
export function VideoSurface({ onElement, hidden, onTap, onUnsupported }: VideoSurfaceProps) {
  if (isWeb) return <WebVideoSurface onElement={onElement} hidden={hidden} />;
  return <FrameVideoSurface onElement={onElement} onTap={onTap} onUnsupported={onUnsupported} />;
}

function FrameVideoSurface({ onElement, onTap, onUnsupported }: Omit<VideoSurfaceProps, "hidden">) {
  const frame = useRef<HtmlFrameHandle>(null);
  const video = useRef<RemoteVideo | null>(null);
  const tap = useRef(onTap);
  tap.current = onTap;

  const release = () => {
    video.current?.dispose();
    video.current = null;
  };
  useEffect(
    () => () => {
      release();
      onElement(null);
    },
    [],
  );

  return (
    <HtmlFrame
      ref={frame}
      html={PAGE}
      fill
      scrollEnabled={false}
      onMessage={(message) => {
        const event = message as PageEvent;
        if (event.on === "ready") {
          // Also when the system restarted the WebView: the player starts over with a new video.
          release();
          if (!event.streaming) return onUnsupported();
          video.current = new RemoteVideo((command) => frame.current?.postMessage(command), event.h264 === true);
          onElement(video.current);
        } else if (event.on === "tap") tap.current();
        else video.current?.receive(event);
      }}
    />
  );
}
