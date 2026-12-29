import {
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useState,
  type ImgHTMLAttributes,
} from "react";
import { Box, Button, Typography } from "@mui/material";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import { useI18n } from "@/contexts/I18nContext";
import { useStaticSvgImageUrl } from "@/hooks/useStaticSvgImageUrl";
import { GitHub } from "@/services/github";
import { g3BorderRadius, G3_PRESETS } from "@/theme/g3Curves";
import { InsideMarkdownLink } from "./MarkdownLink";

interface MarkdownImageProps extends ImgHTMLAttributes<HTMLImageElement> {
  src: string;
  sourcePath: string;
  repoBranch: string;
}

export function MarkdownImage({
  src,
  alt = "",
  sourcePath,
  repoBranch,
  className,
  srcSet,
  ...rest
}: MarkdownImageProps) {
  const { t } = useI18n();
  const statusId = useId();
  const linked = useContext(InsideMarkdownLink);
  const [sources, setSources] = useState(() =>
    GitHub.Proxy.getImageSources(src, sourcePath, repoBranch),
  );
  const [index, setIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const current = sources[index];
  const image = useStaticSvgImageUrl(current?.url);

  function advance() {
    if (current?.proxy !== undefined) {
      GitHub.Proxy.markProxyServiceFailed(current.proxy);
    }
    setLoaded(false);
    setIndex(index + 1);
  }

  const onTimeout = useEffectEvent(advance);

  // Only time out fallbacks. A lazy image can wait offscreen indefinitely.
  useEffect(() => {
    if (index === 0 || current === undefined || loaded) {
      return;
    }
    const timer = window.setTimeout(onTimeout, 15_000);
    return () => window.clearTimeout(timer);
  }, [index, current, loaded]);

  if (current === undefined || image.failed) {
    return (
      <Box
        component="span"
        sx={{
          display: "inline-flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 1,
          maxWidth: "100%",
          boxSizing: "border-box",
          px: 1.5,
          py: 1,
          bgcolor: "action.hover",
          borderRadius: g3BorderRadius(G3_PRESETS.card),
        }}
      >
        <Typography
          component="span"
          variant="body2"
          id={statusId}
          role="status"
          sx={{
            display: "inline-flex",
            alignItems: "center",
            gap: 1,
            overflowWrap: "anywhere",
            textWrap: "balance",
          }}
        >
          <ErrorOutlineIcon color="action" fontSize="small" />
          {alt.trim() === ""
            ? t("ui.markdown.imageUnavailable")
            : t("ui.markdown.namedImageUnavailable", { name: alt })}
        </Typography>
        {!linked && sources.length > 0 && (
          <Button
            variant="outlined"
            aria-describedby={statusId}
            sx={{ minWidth: 44, minHeight: 44, textTransform: "none" }}
            onClick={() => {
              setSources(GitHub.Proxy.getImageSources(src, sourcePath, repoBranch));
              setIndex(0);
              setLoaded(false);
              image.retry();
            }}
          >
            {t("ui.markdown.retryImage")}
          </Button>
        )}
      </Box>
    );
  }

  return (
    <img
      {...rest}
      key={index}
      alt={alt}
      src={image.src}
      srcSet={index === 0 ? srcSet : undefined}
      loading="lazy"
      className={loaded ? `${className ?? ""} loaded`.trim() : className}
      onLoad={() => {
        setLoaded(true);
        if (current.proxy !== undefined) {
          GitHub.Proxy.markProxyServiceSucceeded(current.proxy);
        }
      }}
      onError={advance}
    />
  );
}
