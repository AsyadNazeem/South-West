"""Strict customer hosting configuration merge.

This module performs no filesystem writes or activation.
Unknown hosting configurations require operator review.
"""

import re
import hashlib


PHP_BEGIN = b"# php -- BEGIN cPanel-generated handler, do not edit"
PHP_END = b"# php -- END cPanel-generated handler, do not edit"

REVIEWED_LEGACY = b'<IfModule mod_rewrite.c>\n    RewriteEngine On\n    RewriteBase /\n\n    RewriteRule ^index\\.html$ - [L]\n\n    # Serve prerendered information pages at their original extensionless URLs.\n    RewriteRule ^(contact|faq|shipping|returns|about|privacy-policy|terms)$ $1.html [END]\n\n    RewriteCond %{REQUEST_FILENAME} !-f\n    RewriteCond %{REQUEST_FILENAME} !-d\n    RewriteRule . /index.html [L]\n</IfModule>\n\nOptions -MultiViews\n\n<IfModule mod_headers.c>\n    <FilesMatch "[.]html$">\n        Header set Cache-Control "no-cache"\n    </FilesMatch>\n</IfModule>\n'


REVIEWED_PHASE_3A_SHA256 = "51c16bf7099c0f540c927a0c5f5f66d6f83f8506df3cd80a6313a5287f1a2a35"

REVIEWED_INITIAL_3B_SHA256 = "af928a82a19954c9630235295578cc0cd5b2a20e02c16bc28909e8c078c3bf2c"


REVIEWED_PHASE_3B_SHA256 = "8e1c37b4bbc5a59e4363eb2c4bc4a6a0e0f915c9cf2ebd8fe78f87b2a3c30d68"


REVIEWED_PHASE_4A_SHA256 = "6bb3fdad852b83560c6d1e7a8e12169b0292eff244f4062265bb466d5b0bacf7"
REVIEWED_VARIANT_ROUTES_SHA256 = "7345cdf82c4552027664c8deb06a43d68a8867b7a373698094b5b1b56649c279"
REVIEWED_API_ORIGIN_SHA256 = "671b2b44e5eb37e54620bf14f956056cf0a00624f03bcbe949d5354919a62fd6"
REVIEWED_COMBINED_STOREFRONT_SHA256 = "5f46031a90997e88358603e6e07ee705e55f1a2493ae7e7a5b4db14e2f90de7b"
REVIEWED_CANDIDATE_SHA256 = "6cca4cc476482e7be833a35e6d9040e82f6b0caaa30733203503c18bbc83ae1c"
REVIEWED_PRODUCT_GATEWAY_SHA256 = "60d3e6ab0d9d7600ef7348c272f3d0c7b1ff2cd4e0976d08018b08a683f00149"
REVIEWED_PHASE_3C_SHA256 = "292461c3d82898b548a22edd76df7e7fa61c0ba6e421847778cb6b3e06fa2863"


# Only these reviewed live route literal variants may be reduced to the
# combined-storefront baseline. The whole result must still match its pin.
COMBO_LIVE = br"    RewriteRule ^combo-offers(?:/[^/]+)?/?$ app-shell.html [END]"
COMBO_BASE = br"    RewriteRule ^combo-offers(?:/[a-z0-9]+(?:-[a-z0-9]+)*)?/?$ app-shell.html [END]"
PAYMENT_BASE = b"    RewriteRule ^(payment-result|cart|login|register|set-password|verify-email|forgot-password|reset-password|auth/google/callback)$ app-shell.html [END]"
PAYMENT_SEPARATE = (
    b"    RewriteRule ^payment-result/?$ app-shell.html [END]\n"
    + PAYMENT_BASE.replace(b"(payment-result|cart", b"(cart")
)
OPAQUE_ROUTE_START = b"    RewriteRule ^(?:payment-result|cart|login|register|"
OPAQUE_ROUTE_LIVE = OPAQUE_ROUTE_START.replace(b"payment-result|", b"")


ERROR_DOCUMENT = b"<Files 403.shtml>\norder allow,deny\nallow from all\n</Files>"
COMBO_CONDITION = (
    b"<IfModule mod_setenvif.c>\n"
    b'    SetEnvIf Request_URI "^/combo-offers(/|$)" SW_COMBO_NOINDEX=1\n'
    b"</IfModule>"
)
COMBO_HEADERS = (
    b'    Header always set X-Robots-Tag "noindex, follow" env=SW_COMBO_NOINDEX\n'
    b'    Header always set X-Robots-Tag "noindex, follow" env=REDIRECT_SW_COMBO_NOINDEX\n'
)
HEADER_MODULE = b"<IfModule mod_headers.c>\n"
MEASUREMENT_BLOCK = HEADER_MODULE + b'    <Files "meta-measurement.html">\n'
HOST_SEPARATOR = rb"(?:[ \t]*\r?\n)+"
LIVE_COMBO_POLICY = (
    b"# South West combo-offer indexing policy\n"
    + COMBO_CONDITION.replace(b"(/|$)", b"(/|[?]|$)")
    + b"\n\n" + HEADER_MODULE + COMBO_HEADERS + b"</IfModule>"
)
GUEST_RULE = b"    RewriteRule ^guest-orders/[1-9][0-9]{0,19}/?$ app-shell.html [END]"
CHECKOUT_RULE = b"    RewriteRule ^checkout(/address)?(/[^/]+)?$ app-shell.html [END]"
SHELL_GUARD = br"    RewriteRule ^app-shell\.html$ - [R=404,END]"
LIVE_ROUTE_GROUP = (
    SHELL_GUARD + b"\n\n"
    + b"    RewriteRule ^payment-result/?$ app-shell.html [END]\n"
    + b"    RewriteRule ^combo-offers/?$ app-shell.html [END]\n"
    + b"    RewriteRule ^combo-offers/[^/]+/?$ app-shell.html [END]\n"
    + GUEST_RULE + b"\n\n"
)
LIVE_UTILITY_RULES = PAYMENT_SEPARATE.split(b"\n", 1)[1] + b"\n" + CHECKOUT_RULE + b"\n"
PORTABLE_UTILITY_RULES = b"\n".join((PAYMENT_BASE, COMBO_BASE, CHECKOUT_RULE, GUEST_RULE, b""))


def literal_lines(block):
    return rb"\r?\n".join(re.escape(line) for line in block.split(b"\n"))


HOST_TAIL = re.compile(
    rb"(?:\r?\n){2}(?P<error>" + literal_lines(ERROR_DOCUMENT)
    + rb")(?P<gap>" + HOST_SEPARATOR + rb")(?P<combo>"
    + literal_lines(LIVE_COMBO_POLICY) + HOST_SEPARATOR + rb")?\Z"
)


def split_host_tail(prefix):
    match = HOST_TAIL.search(prefix)
    if not match:
        return prefix, b"", False
    return prefix[:match.start()], match["error"] + match["gap"], match["combo"] is not None


def restore_portable_combo_policy(prefix):
    # Recreate the exact portable location only for recognition. The output
    # uses the candidate's own pinned policy regardless of live placement.
    return prefix.replace(
        MEASUREMENT_BLOCK,
        COMBO_CONDITION + b"\n\n" + HEADER_MODULE + COMBO_HEADERS + b'    <Files "meta-measurement.html">\n',
        1,
    )


def reviewed_live_routes(prefix, relocated_combo=False):
    # Exact, line-bounded replacements. No generic normalization of server
    # directives is allowed, including rules adjacent to these hotfixes.
    normalized = b"\n" + prefix + b"\n"
    if relocated_combo and normalized.count(LIVE_ROUTE_GROUP) == normalized.count(LIVE_UTILITY_RULES) == 1:
        normalized = normalized.replace(LIVE_ROUTE_GROUP, SHELL_GUARD + b"\n\n", 1)
        normalized = normalized.replace(LIVE_UTILITY_RULES, PORTABLE_UTILITY_RULES, 1)
    routes = (
        (COMBO_LIVE, COMBO_BASE),
        (COMBO_LIVE.replace(b"(?:/", b"(/"), COMBO_BASE),
        (PAYMENT_SEPARATE, PAYMENT_BASE),
        (PAYMENT_SEPARATE.replace(b"^payment-result/", b"^(payment-result)/"), PAYMENT_BASE),
        (PAYMENT_BASE.replace(b"^(payment-result|", b"^(payment-result/?|"), PAYMENT_BASE),
    )
    for live, baseline in routes:
        normalized = normalized.replace(b"\n" + live + b"\n", b"\n" + baseline + b"\n")
    if b"\n" + PAYMENT_BASE + b"\n" in normalized:
        normalized = normalized.replace(b"\n" + OPAQUE_ROUTE_LIVE, b"\n" + OPAQUE_ROUTE_START)
    return hashlib.sha256(normalized[1:]).hexdigest() == REVIEWED_COMBINED_STOREFRONT_SHA256


def require(condition, message):
    if not condition:
        raise ValueError(message)


def merge_hosting_config(live, candidate):
    """Return reviewed customer rules plus preserved PHP handler."""

    require(
        isinstance(live, bytes)
        and isinstance(candidate, bytes),
        "Configurations must be supplied as bytes",
    )

    require(
        b"\x00" not in live and b"\x00" not in candidate,
        "Invalid configuration content",
    )

    require(
        live.count(PHP_BEGIN) == 1
        and live.count(PHP_END) == 1,
        "Expected exactly one cPanel PHP handler block",
    )

    require(
        PHP_BEGIN not in candidate
        and PHP_END not in candidate,
        "Candidate already contains cPanel handler markers",
    )

    require(
        b"addhandler" not in candidate.lower()
        and b"mime_module" not in candidate.lower(),
        "Candidate contains unexpected handler directives",
    )

    start = live.index(PHP_BEGIN)
    end = live.index(PHP_END) + len(PHP_END)

    require(start < end - len(PHP_END) and (start == 0 or live[start - 1:start] == b"\n"),
            "Invalid PHP handler ordering or placement")

    prefix = live[:start]
    suffix = live[end:]

    raw_application, preserved_error_document, relocated_combo = split_host_tail(prefix)
    reviewed_prefix = raw_application.rstrip(b" \t\r\n").replace(b"\r\n", b"\n")
    normalized = restore_portable_combo_policy(reviewed_prefix) if relocated_combo else reviewed_prefix
    normalized_sha = hashlib.sha256(normalized + b"\n").hexdigest()
    reviewed_hashes = {
        REVIEWED_COMBINED_STOREFRONT_SHA256,
    } if relocated_combo else {
        REVIEWED_PHASE_3A_SHA256, REVIEWED_INITIAL_3B_SHA256, REVIEWED_PHASE_3B_SHA256,
        REVIEWED_PHASE_3C_SHA256, REVIEWED_PHASE_4A_SHA256, REVIEWED_VARIANT_ROUTES_SHA256,
        REVIEWED_API_ORIGIN_SHA256, REVIEWED_COMBINED_STOREFRONT_SHA256, REVIEWED_CANDIDATE_SHA256,
    }
    require(
        normalized_sha in reviewed_hashes
        or (not relocated_combo and reviewed_prefix == REVIEWED_LEGACY.rstrip(b" \t\r\n"))
        or reviewed_live_routes(normalized, relocated_combo),
        "Unexpected hosting directives; operator review required (application SHA-256: "
        + hashlib.sha256(reviewed_prefix + b"\n").hexdigest() + ")",
    )

    require(
        not suffix.strip(),
        "Unexpected directives after PHP handler",
    )

    handler = live[start:]

    lines = live[start:end].splitlines()

    require(
        len(lines) == 6,
        "Unexpected PHP handler structure",
    )

    require(
        lines[0] == PHP_BEGIN
        and lines[-1] == PHP_END,
        "Invalid PHP handler markers",
    )

    require(
        lines[1].startswith(b"# Set the "),
        "Unexpected PHP handler comment",
    )

    require(
        lines[2].strip() == b"<IfModule mime_module>"
        and lines[4].strip() == b"</IfModule>",
        "Invalid PHP handler module",
    )

    require(
        re.fullmatch(
            rb"AddHandler application/x-httpd-ea-php84___lsphp "
            rb"\.php \.php8 \.phtml",
            lines[3].strip(),
        ) is not None,
        "Unexpected PHP handler directive",
    )

    require(
        candidate.startswith(b"Options -MultiViews"),
        "Unexpected candidate configuration",
    )

    require(
        b"ErrorDocument 404 /404.html" in candidate,
        "Candidate missing reviewed 404 configuration",
    )

    require(
        candidate.endswith(b"\n"),
        "Candidate must end with a newline",
    )

    require(
        hashlib.sha256(candidate).hexdigest()
        == REVIEWED_CANDIDATE_SHA256,
        "Candidate differs from reviewed SEO configuration",
    )

    return candidate + b"\n" + preserved_error_document + handler
