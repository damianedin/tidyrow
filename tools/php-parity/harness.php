<?php
// Parity harness: runs the REAL auditSignals() from the CRM's audyt.php on a saved fixture and prints its facts as JSON.
// - audyt.php is only READ. It is loaded into memory with one change: auditHttp() (the network part) is replaced by a stub
//   that answers from the fixture, so both implementations (PHP and TypeScript) see exactly the same pages.
// - Nothing is sent anywhere. auditMail() and the Claude call are never invoked.
// Usage: php harness.php <fixture.json> <path-to-audyt.php>
declare(strict_types=1);

[$self, $fixturePath, $auditPath] = $argv + [null, null, null];
if (!$fixturePath || !$auditPath) { fwrite(STDERR, "usage: php harness.php <fixture.json> <audyt.php>\n"); exit(2); }

$fx = json_decode((string)file_get_contents($fixturePath), true, 512, JSON_THROW_ON_ERROR);
$GLOBALS['FX'] = $fx;

define('DATA', sys_get_temp_dir());
// This CLI build ships without mbstring; the polyfill is character-based like the real function for UTF-8.
if (!function_exists('mb_substr')) {
    function mb_substr(string $s, int $start, ?int $length = null, ?string $enc = null): string {
        $chars = preg_split('//u', $s, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        return implode('', array_slice($chars, $start, $length));
    }
}

$src = (string)file_get_contents($auditPath);
$src = preg_replace('~^<\?php\s*~', '', $src);
$src = preg_replace('~declare\(strict_types=1\);~', '', $src, 1);
$start = strpos($src, 'function auditHttp(');
$end = strpos($src, 'function auditNormUrl(');
if ($start === false || $end === false) { fwrite(STDERR, "auditHttp/auditNormUrl markers not found\n"); exit(3); }
$stub = <<<'PHPSTUB'
function auditHttp(string $url, int $timeout = 20, bool $body = true): array {
    $fx = $GLOBALS['FX'];
    $path = (string)parse_url($url, PHP_URL_PATH);
    if (str_contains($url, 'googleapis.com')) return ['code' => 0, 'url' => $url, 'redirects' => 0, 'time' => 0.0, 'body' => '', 'error' => 'stub'];
    if ($path === '/sitemap.xml') return ['code' => (int)$fx['sitemapStatus'], 'url' => $url, 'redirects' => 0, 'time' => 0.1, 'body' => $body ? (string)$fx['sitemapBody'] : '', 'error' => ''];
    if ($path === '/robots.txt') return ['code' => $fx['robotsTxt'] ? 200 : 404, 'url' => $url, 'redirects' => 0, 'time' => 0.1, 'body' => '', 'error' => ''];
    return ['code' => 200, 'url' => (string)$fx['finalUrl'], 'redirects' => (int)$fx['redirects'], 'time' => (float)$fx['serverTimeS'], 'body' => (string)$fx['html'], 'error' => ''];
}

PHPSTUB;
$src = substr($src, 0, $start) . $stub . substr($src, $end);
// eval() is intentional and safe here: it runs only the owner's own local audyt.php (path given on the command line by the
// developer) with the network function stubbed. Fixture content is never evaluated; it is only read as JSON data.
// This is a development-only comparison tool and is not part of the audit engine at runtime.
eval($src);

$facts = auditSignals((string)$fx['finalUrl']);
if (isset($facts['error'])) { fwrite(STDERR, "auditSignals error: {$facts['error']}\n"); exit(4); }
unset($facts['page_text_sample']);
// Optional PageSpeed scenario: --psi=73 simulates a measured mobile score, otherwise the area is estimated from server time.
$psi = null;
foreach ($argv as $a) { if (preg_match('~^--psi=(\d+)$~', $a, $m)) $psi = (int)$m[1]; }
$facts['pagespeed_mobile'] = $psi === null ? null : ['score' => $psi, 'lcp' => '', 'speed_index' => '', 'cls' => '', 'tbt' => ''];
$rules = auditRules($facts); // fallback scoring from audyt.php: 8 areas, 0-10 each
unset($facts['pagespeed_mobile']);
echo json_encode(['facts' => $facts, 'scores' => $rules['scores']], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION);
