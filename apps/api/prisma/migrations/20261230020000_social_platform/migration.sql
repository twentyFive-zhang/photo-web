-- 社交链接 → 社交平台（JIANGLIUER-558）
-- 将 SiteSetting.socialLinks 中存量旧 `{label, url}` 条目转换为新结构
-- `{platform, username, qrKey, legacyUrl?}`：
--   1) 已是新结构（含 platform）的条目规范化保留（qrKey / legacyUrl 原样）；
--   2) 旧条目：label 命中平台别名直接用；否则按 URL host 映射常用平台；
--      仍未命中归入 other，旧 label 存入 username、旧链接保留在 legacyUrl（不丢数据）；
--   3) 用户名从 URL 路径按平台规则尽力解析；解析失败回落 label / 原 URL；
--   4) 脏条目（非对象 / 空字段）跳过；无法解析 URL 时不会报错。
-- 幂等：新结构条目重复执行结果不变；服务层 normalizeSocialLinks 亦做同样兜底转换。
DO $$
DECLARE
  row_rec RECORD;
  item JSONB;
  out_items JSONB;
  label TEXT;
  url TEXT;
  host TEXT;
  path TEXT;
  segs TEXT[];
  platform TEXT;
  extracted TEXT;
  username TEXT;
  qr_key TEXT;
  legacy_url TEXT;
  parsed_url BOOLEAN;
  idx INTEGER;
  i INTEGER;
  h_suffix TEXT;
  h_platform TEXT;
BEGIN
  FOR row_rec IN
    SELECT id, "socialLinks"
    FROM "SiteSetting"
    WHERE jsonb_typeof("socialLinks") = 'array'
  LOOP
    out_items := '[]'::jsonb;

    FOR item IN
      SELECT value FROM jsonb_array_elements(row_rec."socialLinks")
    LOOP
      IF jsonb_typeof(item) <> 'object' THEN
        CONTINUE;
      END IF;

      -- 新结构（含 platform）
      IF jsonb_typeof(item->'platform') = 'string' THEN
        platform := btrim(item->>'platform');
        IF platform NOT IN (
          'weibo', 'xiaohongshu', 'douyin', 'bilibili', 'wechat', 'qq',
          'zhihu', 'douban', 'github', 'instagram', 'x', 'youtube',
          'facebook', 'tiktok', 'telegram', 'other'
        ) THEN
          platform := 'other';
        END IF;

        username := COALESCE(
          NULLIF(btrim(COALESCE(item->>'username', '')), ''),
          NULLIF(btrim(COALESCE(item->>'label', '')), '')
        );
        IF username IS NULL THEN
          CONTINUE;
        END IF;

        IF jsonb_typeof(item->'qrKey') = 'string'
          AND btrim(item->>'qrKey') <> '' THEN
          qr_key := btrim(item->>'qrKey');
        ELSE
          qr_key := NULL;
        END IF;

        IF jsonb_typeof(item->'legacyUrl') = 'string'
          AND btrim(item->>'legacyUrl') ~* '^https?://' THEN
          legacy_url := btrim(item->>'legacyUrl');
        ELSE
          legacy_url := NULL;
        END IF;

        IF legacy_url IS NOT NULL THEN
          out_items := out_items || jsonb_build_array(
            jsonb_build_object(
              'platform', platform,
              'username', username,
              'qrKey', qr_key,
              'legacyUrl', legacy_url
            )
          );
        ELSE
          out_items := out_items || jsonb_build_array(
            jsonb_build_object(
              'platform', platform,
              'username', username,
              'qrKey', qr_key
            )
          );
        END IF;
        CONTINUE;
      END IF;

      -- 旧结构 {label, url}
      label := btrim(COALESCE(item->>'label', ''));
      url := btrim(COALESCE(item->>'url', ''));
      IF label = '' AND url = '' THEN
        CONTINUE;
      END IF;

      -- 1) label 命中平台别名直接用
      platform := CASE regexp_replace(lower(label), '[[:space:]]+', '', 'g')
        WHEN '微博' THEN 'weibo'
        WHEN '新浪微博' THEN 'weibo'
        WHEN 'weibo' THEN 'weibo'
        WHEN '小红书' THEN 'xiaohongshu'
        WHEN '红书' THEN 'xiaohongshu'
        WHEN 'xiaohongshu' THEN 'xiaohongshu'
        WHEN 'xhs' THEN 'xiaohongshu'
        WHEN '抖音' THEN 'douyin'
        WHEN 'douyin' THEN 'douyin'
        WHEN '哔哩哔哩' THEN 'bilibili'
        WHEN '哔喱哔喱' THEN 'bilibili'
        WHEN 'b站' THEN 'bilibili'
        WHEN 'bilibili' THEN 'bilibili'
        WHEN '微信' THEN 'wechat'
        WHEN 'wechat' THEN 'wechat'
        WHEN 'weixin' THEN 'wechat'
        WHEN 'qq' THEN 'qq'
        WHEN '腾讯qq' THEN 'qq'
        WHEN '知乎' THEN 'zhihu'
        WHEN 'zhihu' THEN 'zhihu'
        WHEN '豆瓣' THEN 'douban'
        WHEN 'douban' THEN 'douban'
        WHEN 'github' THEN 'github'
        WHEN 'gh' THEN 'github'
        WHEN 'instagram' THEN 'instagram'
        WHEN 'ins' THEN 'instagram'
        WHEN 'ig' THEN 'instagram'
        WHEN 'x' THEN 'x'
        WHEN 'twitter' THEN 'x'
        WHEN '推特' THEN 'x'
        WHEN 'x（twitter）' THEN 'x'
        WHEN 'x(twitter)' THEN 'x'
        WHEN 'youtube' THEN 'youtube'
        WHEN '油管' THEN 'youtube'
        WHEN 'facebook' THEN 'facebook'
        WHEN '脸书' THEN 'facebook'
        WHEN 'tiktok' THEN 'tiktok'
        WHEN 'telegram' THEN 'telegram'
        WHEN 'tg' THEN 'telegram'
        WHEN '电报' THEN 'telegram'
        WHEN '其他' THEN 'other'
        WHEN 'other' THEN 'other'
        ELSE NULL
      END;

      -- 2) URL 解析（host 映射到平台 + 提取路径）
      parsed_url := url ~* '^https?://[^[:space:]]+';
      host := NULL;
      extracted := NULL;
      IF parsed_url THEN
        host := lower(substring(url from '^https?://([^/:?#]+)'));
      END IF;

      IF platform IS NULL AND host IS NOT NULL THEN
        FOR h_suffix, h_platform IN
          SELECT * FROM (VALUES
            ('weixin.qq.com', 'wechat'),
            ('u.wechat.com', 'wechat'),
            ('weibo.com', 'weibo'),
            ('weibo.cn', 'weibo'),
            ('xiaohongshu.com', 'xiaohongshu'),
            ('xhslink.com', 'xiaohongshu'),
            ('douyin.com', 'douyin'),
            ('iesdouyin.com', 'douyin'),
            ('bilibili.com', 'bilibili'),
            ('b23.tv', 'bilibili'),
            ('qq.com', 'qq'),
            ('zhihu.com', 'zhihu'),
            ('douban.com', 'douban'),
            ('github.com', 'github'),
            ('instagram.com', 'instagram'),
            ('x.com', 'x'),
            ('twitter.com', 'x'),
            ('youtube.com', 'youtube'),
            ('youtu.be', 'youtube'),
            ('facebook.com', 'facebook'),
            ('fb.com', 'facebook'),
            ('tiktok.com', 'tiktok'),
            ('t.me', 'telegram'),
            ('telegram.me', 'telegram')
          ) AS t(suffix, platform)
        LOOP
          IF host = h_suffix
            OR (
              length(host) > length(h_suffix)
              AND right(host, length(h_suffix) + 1) = '.' || h_suffix
            ) THEN
            platform := h_platform;
            EXIT;
          END IF;
        END LOOP;
      END IF;

      IF platform IS NULL THEN
        platform := 'other';
      END IF;

      IF parsed_url THEN
        path := COALESCE(
          substring(url from '^https?://[^/?#]+([^?#]*)'),
          ''
        );
        path := regexp_replace(path, '^/+', '');
        path := regexp_replace(path, '/+$', '');
        IF path <> '' THEN
          segs := string_to_array(path, '/');
        ELSE
          segs := ARRAY[]::TEXT[];
        END IF;

        IF cardinality(segs) > 0 THEN
          IF platform = 'xiaohongshu' THEN
            idx := NULL;
            FOR i IN 1..cardinality(segs) LOOP
              IF lower(segs[i]) = 'profile' THEN
                idx := i;
                EXIT;
              END IF;
            END LOOP;
            IF idx IS NOT NULL AND idx < cardinality(segs) THEN
              extracted := segs[idx + 1];
            END IF;
            IF extracted IS NULL THEN
              extracted := segs[cardinality(segs)];
            END IF;
          ELSIF platform = 'douyin' THEN
            idx := NULL;
            FOR i IN 1..cardinality(segs) LOOP
              IF lower(segs[i]) = 'user' THEN
                idx := i;
                EXIT;
              END IF;
            END LOOP;
            IF idx IS NOT NULL AND idx < cardinality(segs) THEN
              extracted := segs[idx + 1];
            END IF;
            IF extracted IS NULL THEN
              extracted := segs[cardinality(segs)];
            END IF;
          ELSIF platform = 'bilibili' THEN
            extracted := segs[1];
          ELSIF platform = 'weibo' THEN
            IF lower(segs[1]) IN ('u', 'n') AND cardinality(segs) >= 2 THEN
              extracted := segs[2];
            ELSE
              extracted := segs[1];
            END IF;
          ELSIF platform IN ('zhihu', 'douban') THEN
            idx := NULL;
            FOR i IN 1..cardinality(segs) LOOP
              IF lower(segs[i]) = 'people' THEN
                idx := i;
                EXIT;
              END IF;
            END LOOP;
            IF idx IS NOT NULL AND idx < cardinality(segs) THEN
              extracted := segs[idx + 1];
            END IF;
            IF extracted IS NULL THEN
              extracted := segs[cardinality(segs)];
            END IF;
          ELSIF platform = 'youtube' THEN
            IF segs[1] LIKE '@%' THEN
              extracted := ltrim(segs[1], '@');
            ELSIF lower(segs[1]) IN ('channel', 'c', 'user')
              AND cardinality(segs) >= 2 THEN
              extracted := segs[2];
            ELSE
              extracted := segs[cardinality(segs)];
            END IF;
          ELSIF platform = 'tiktok' THEN
            IF segs[1] LIKE '@%' THEN
              extracted := ltrim(segs[1], '@');
            ELSE
              extracted := segs[cardinality(segs)];
            END IF;
          ELSIF platform = 'telegram' THEN
            extracted := ltrim(segs[1], '@');
          ELSIF platform = 'facebook' THEN
            IF lower(segs[1]) = 'profile.php' THEN
              extracted := substring(url from '[?&]id=([^&#]+)');
            ELSE
              extracted := ltrim(segs[1], '@');
            END IF;
          ELSIF platform IN ('github', 'instagram', 'x') THEN
            extracted := ltrim(segs[1], '@');
          ELSE
            extracted := segs[cardinality(segs)];
          END IF;
        END IF;

        extracted := NULLIF(btrim(COALESCE(extracted, '')), '');
      END IF;

      IF platform = 'other' THEN
        username := COALESCE(
          NULLIF(label, ''),
          extracted,
          NULLIF(url, '')
        );
        IF username IS NULL THEN
          CONTINUE;
        END IF;
        IF parsed_url THEN
          out_items := out_items || jsonb_build_array(
            jsonb_build_object(
              'platform', 'other',
              'username', username,
              'qrKey', NULL::text,
              'legacyUrl', url
            )
          );
        ELSE
          out_items := out_items || jsonb_build_array(
            jsonb_build_object(
              'platform', 'other',
              'username', username,
              'qrKey', NULL::text
            )
          );
        END IF;
      ELSE
        username := COALESCE(extracted, NULLIF(label, ''), NULLIF(url, ''));
        IF username IS NULL THEN
          CONTINUE;
        END IF;
        out_items := out_items || jsonb_build_array(
          jsonb_build_object(
            'platform', platform,
            'username', username,
            'qrKey', NULL::text
          )
        );
      END IF;
    END LOOP;

    UPDATE "SiteSetting"
    SET "socialLinks" = out_items,
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE id = row_rec.id;
  END LOOP;
END $$;
