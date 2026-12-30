import json
import re
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
import yaml

ROOT = Path(__file__).resolve().parents[2]


class PrivateReleaseTests(unittest.TestCase):
    def test_shared_scope_renders_every_limiter_without_client_ip_keys(self):
        with tempfile.TemporaryDirectory() as directory:
            config_path = Path(directory) / 'kong.yml'
            env = dict(os.environ,
                       KONG_DECLARATIVE_TEMPLATE=str(ROOT / 'infra/kong/kong.yml'),
                       KONG_DECLARATIVE_CONFIG=str(config_path),
                       LUMIERE_GATEWAY_RATE_LIMIT_SCOPE='service')
            subprocess.run(['sh', str(ROOT / 'infra/kong/render-config.sh'), '--render-only'],
                           env=env, check=True)
            rendered = yaml.safe_load(config_path.read_text())
            limiters = [plugin['config'] for service in rendered['services']
                        for plugin in service.get('plugins', [])
                        if plugin['name'] == 'rate-limiting']
            self.assertTrue(limiters)
            for limiter in limiters:
                self.assertEqual(limiter['limit_by'], 'service')
                self.assertEqual(limiter['policy'], 'cluster')
                self.assertFalse(limiter['fault_tolerant'])
            auth = next(s for s in rendered['services'] if s['name'] == 'api-auth-signin')
            self.assertEqual(auth['plugins'][0]['config']['minute'], 10)
            self.assertEqual(auth['plugins'][0]['config']['hour'], 100)

    def test_gateway_rejects_disabled_features_without_upstreams(self):
        config = yaml.safe_load((ROOT / 'infra/kong/kong.yml').read_text())
        services = {service['name']: service for service in config['services']}
        for name, status in [('web-ai', 503), ('api-auth-signup', 403),
                             ('disabled-ingestion', 404), ('scanner-reject', 404)]:
            service = services[name]
            self.assertEqual(service['url'], 'http://127.0.0.1:1')
            plugin = service['plugins'][0]
            self.assertEqual(plugin['name'], 'request-termination')
            self.assertEqual(plugin['config']['status_code'], status)

    def test_alpha_workbench_admits_only_reviewed_paths_and_methods(self):
        config = yaml.safe_load((ROOT / 'infra/kong/kong.yml').read_text())
        service = next(item for item in config['services'] if item['name'] == 'web-ai-alpha-pilot')
        self.assertEqual(service['url'], 'http://__WEB_UPSTREAM_HOST__:__WEB_UPSTREAM_PORT__')
        routes = service['routes']
        fixture = json.loads((ROOT / 'scripts/tests/fixtures/kong-alpha-ai-routes.json').read_text())
        for route in routes:
            self.assertFalse(route['strip_path'])
            self.assertEqual(route['regex_priority'], 10)
            for pattern in route['paths']:
                self.assertTrue(pattern.startswith('~/'), pattern)
                self.assertTrue(pattern.endswith('$'), pattern)

        def allowed(method, path):
            return any(method in route['methods'] and re.match(pattern[1:], path)
                       for route in routes for pattern in route['paths'])

        for method, paths in fixture.items():
            for path in paths:
                with self.subTest(method=method, path=path):
                    self.assertTrue(allowed(method.upper(), path))
                    for suffix in ['/', '/extra']:
                        self.assertFalse(allowed(method.upper(), path + suffix))
                    self.assertFalse(allowed(method.upper(), '/prefix' + path))
                    for unsupported in ['PUT', 'PATCH', 'DELETE']:
                        if path not in fixture.get(unsupported.lower(), []):
                            self.assertFalse(allowed(unsupported, path))
        for method, path in [
            ('GET', '/api/ai/harness/privacy-policy/effective'),
            ('GET', '/api/ai/report/compose'),
            ('GET', '/api/ai/inventory/low-stock'),
            ('GET', '/api/ai/evidence/runs/export'),
            ('GET', '/api/ai/evidence/review-queue'),
            ('GET', '/api/ai/evidence/rag-outcomes'),
            ('GET', '/api/ai/evidence/runs/history'),
            ('GET', '/api/ai/skills/finance/finance_report_review'),
            ('POST', '/api/ai/skills/certifications/42'),
            ('POST', '/api/ai/knowledge/skill-promotions/company/42'),
            ('GET', '/api/ai/knowledge/skill-promotions/42/review'),
            ('POST', '/api/ai/skills/finance/unknown_review'),
            ('POST', '/api/ai/skills/finance/finance_report_review_extra'),
            ('POST', '/api/ai/skills/report-analysis/extra'),
            ('POST', '/api/ai/skills/other/readiness'),
            ('POST', '/api/ai/skills/run'),
            ('GET', '/api/ai/skills/provision-surfaces'),
            ('POST', '/api/ai/skills/user-access'),
            ('GET', '/api/ai/skills/published/42/run'),
            ('POST', '/api/ai/skills/sync'),
            ('POST', '/api/ai/local-runner/devices'),
            ('POST', '/api/ai/local-runner/pair'),
            ('POST', '/api/ai/local-runner/devices/revoke'),
            ('POST', '/api/ai/local-runner/runs'),
            ('GET', '/api/ai/local-runner/runs/run-1/events'),
            ('POST', '/api/ai/health'),
            ('POST', '/api/ai/skills'),
            ('GET', '/api/ai/skills/config'),
            ('POST', '/api/ai/skills/config'),
            ('GET', '/api/ai/import/analyze'),
            ('GET', '/api/ai/import/preview'),
            ('POST', '/api/ai/import/unknown'),
            ('GET', '/api/ai/skills/import-mapping'),
            ('GET', '/api/ai/skills/daily-briefing'),
            ('GET', '/api/ai/skills/insights-scan'),
            ('GET', '/api/ai/policy/evaluate'),
            ('GET', '/api/ai/rag'),
            ('GET', '/api/ai/rag/stream'),
            ('POST', '/api/ai/rag/stream/extra'),
            ('GET', '/api/ai/acceptance/session'),
            ('GET', '/api/ai/context/ingest'),
            ('POST', '/api/ai/context/document'),
            ('GET', '/api/ai/evidence/ingestion/documents'),
            ('POST', '/api/ai/search'),
            ('POST', '/api/ai/forms/unknown'),
            ('POST', '/api/ai/vision/analyze'),
            ('POST', '/api/ai/skills/price-search'),
            ('POST', '/api/ai/skills/process-research'),
            ('POST', '/api/ai/skills/supplier-discovery'),
            ('POST', '/api/ai/distributor/credit-hold-summary'),
            ('POST', '/api/ai/distributor/delivery-run-summary'),
        ]:
            self.assertFalse(allowed(method, path), (method, path))
        for identifier in ['0', '-1', '01', '1x']:
            self.assertFalse(allowed('GET', '/api/ai/skills/certifications/' + identifier))
            self.assertFalse(allowed('POST', '/api/ai/skills/published/' + identifier + '/run'))
            self.assertFalse(allowed('GET', '/api/ai/knowledge/skill-promotions/company/' + identifier))
            self.assertFalse(allowed('POST', '/api/ai/knowledge/skill-promotions/' + identifier + '/review'))

    def test_every_proxy_service_has_postgres_fail_closed_rate_limits(self):
        config = yaml.safe_load((ROOT / 'infra/kong/kong.yml').read_text())
        for service in config['services']:
            if service['url'] == 'http://127.0.0.1:1':
                continue
            limiter = next(plugin['config'] for plugin in service['plugins']
                           if plugin['name'] == 'rate-limiting')
            self.assertFalse(limiter['fault_tolerant'], service['name'])
            self.assertEqual(limiter['policy'], 'cluster')
            self.assertNotIn('redis', limiter)
            self.assertGreater(limiter['hour'], limiter['minute'])

    def test_offline_reads_and_signed_webhook_have_distinct_upstreams(self):
        config = yaml.safe_load((ROOT / 'infra/kong/kong.yml').read_text())
        services = {service['name']: service for service in config['services']}
        for name, origin, methods, allowed in [
            ('api-offline', 'http://__WEB_UPSTREAM_HOST__:__WEB_UPSTREAM_PORT__', ['GET'],
             ['/api/offline/product-categories/' + action for action in ('scope', 'pull', 'snapshot', 'grant')]
             + ['/api/offline/warehouse/receipts', '/api/offline/warehouse/reviews']),
            ('whatsapp-meta-callback', 'http://__API_SERVER_UPSTREAM_HOST__:__API_SERVER_UPSTREAM_PORT__',
             ['GET', 'POST'], ['/v1/webhooks/whatsapp/meta']),
        ]:
            service = services[name]
            self.assertEqual(service['url'], origin)
            [route] = service['routes']
            self.assertEqual(route['methods'], methods)
            self.assertFalse(route['strip_path'])
            def matches(path):
                return any(re.match(pattern[1:], path) for pattern in route['paths'])
            for path in allowed:
                self.assertTrue(matches(path), path)
                self.assertFalse(matches(path + '/extra'))
            for path in ['/api/offline/other', '/v1/webhooks/whatsapp', '/v1/whatsapp/messages/1/dispatch']:
                self.assertFalse(matches(path))

    def test_momo_callback_admits_one_exact_path_and_hides_its_secret(self):
        config = yaml.safe_load((ROOT / 'infra/kong/kong.yml').read_text())
        service = next(s for s in config['services'] if s['name'] == 'mtn-momo-callback')
        self.assertEqual(service['url'],
                         'http://__API_SERVER_UPSTREAM_HOST__:__API_SERVER_UPSTREAM_PORT__')
        [route] = service['routes']
        self.assertEqual(route['methods'], ['POST', 'PUT'])
        self.assertFalse(route['strip_path'])
        pattern = route['paths'][0][1:]
        base = '/v1/webhooks/payments/mtn-momo'
        self.assertTrue(re.match(pattern, f'{base}/12/abc_-9'))
        for path in [base, f'{base}/12', f'{base}/0/abc', f'{base}/12/abc/extra',
                     f'{base}/x/abc', f'/prefix{base}/12/abc', '/v1/payments/mobile-money/setup']:
            self.assertFalse(re.match(pattern, path), path)

        log_format = (ROOT / 'infra/kong/log-format.conf').read_text()
        source, target = re.search(r'"~\*(.+)" "(.+)";', log_format).groups()
        source = source.replace('(?<', '(?P<')
        target = re.sub(r'\$(\w+)', r'\\g<\1>', target)
        line = f'POST {base}/12/s3cret?x=s3cret HTTP/1.1'
        self.assertEqual(re.sub(source, target, line), f'POST {base}/12/[redacted] HTTP/1.1')
        self.assertNotIn('$request_uri', log_format)
        for name in ['infra/kong/Dockerfile', 'docker-compose.yml']:
            self.assertRegex((ROOT / name).read_text(),
                             r'KONG_PROXY_ACCESS_LOG(: |=")/dev/stdout lumiere')

    def test_api_server_readiness_admits_one_get_path_only(self):
        config = yaml.safe_load((ROOT / 'infra/kong/kong.yml').read_text())
        service = next(s for s in config['services'] if s['name'] == 'api-server-readiness')
        self.assertEqual(
            service['url'],
            'http://__API_SERVER_UPSTREAM_HOST__:__API_SERVER_UPSTREAM_PORT__/health/ready')
        [route] = service['routes']
        self.assertEqual(route['paths'], ['~/health/api$'])
        self.assertEqual(route['methods'], ['GET'])
        self.assertTrue(route['strip_path'])
        pattern = route['paths'][0][1:]
        self.assertTrue(re.match(pattern, '/health/api'))
        for path in ['/health/api/', '/health/api/extra', '/health/apix', '/prefix/health/api',
                     '/health/ready', '/health']:
            self.assertFalse(re.match(pattern, path), path)

    def test_robots_never_reaches_web(self):
        config = yaml.safe_load((ROOT / 'infra/kong/kong.yml').read_text())
        robots = next(service for service in config['services'] if service['name'] == 'robots')
        self.assertEqual(robots['plugins'][0]['config']['body'], 'User-agent: *\nDisallow: /\n')
        self.assertIn('Disallow: /', (ROOT / 'frontend/web/public/robots.txt').read_text())


if __name__ == '__main__':
    unittest.main()
