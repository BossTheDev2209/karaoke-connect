use url::Url;

/// True if `url` is on the app origin (scheme + host + port exactly).
pub fn is_app_url(url: &Url, origin: &str) -> bool {
    url.origin().ascii_serialization() == origin
}

/// Only https links may leave to the default browser.
pub fn should_open_external(url: &Url) -> bool {
    url.scheme() == "https"
}

#[cfg(test)]
mod tests {
    use super::*;

    const O: &str = "https://karaoke-connect.vercel.app";
    fn app(s: &str) -> bool {
        Url::parse(s).map(|u| is_app_url(&u, O)).unwrap_or(false)
    }

    #[test]
    fn same_origin_allowed() {
        assert!(app("https://karaoke-connect.vercel.app/"));
        assert!(app("https://karaoke-connect.vercel.app/room/ABCD?x=1#y"));
    }

    #[test]
    fn other_origin_denied() {
        assert!(!app("https://example.com/"));
        assert!(!app("https://karaoke-connect.vercel.app:8443/"));
    }

    #[test]
    fn dangerous_or_malformed_denied() {
        assert!(!app("javascript:alert(1)"));
        assert!(!app("file:///C:/x"));
        assert!(!app("not a url"));
        assert!(!app(""));
    }

    #[test]
    fn lookalikes_denied() {
        assert!(!app("https://karaoke-connect.vercel.app.evil.com/"));
        assert!(!app("https://karaoke-connect.vercel.app@evil.com/"));
    }

    #[test]
    fn scheme_mismatch_denied() {
        assert!(!app("http://karaoke-connect.vercel.app/"));
    }

    #[test]
    fn external_only_https() {
        let t = |s: &str| should_open_external(&Url::parse(s).unwrap());
        assert!(t("https://example.com/"));
        assert!(!t("http://example.com/"));
        assert!(!t("javascript:alert(1)"));
        assert!(!t("file:///C:/x"));
    }
}
