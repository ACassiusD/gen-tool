import base64
import copy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app


DESCRIPTION = 'A green ceramic mug sits to the left of an open notebook. Warm light falls across the table.'
KITE_BRIEF = 'A red kite on a beach. In the video, have the camera track left.'
KITE_MOTION = 'The kite rises and its tail dips as the camera tracks left.'


class MockService(BaseHTTPRequestHandler):
    queued = []
    llm_requests = []
    uploaded = False
    chat_available = True
    resolution_catalog = {'input': {'required': {
        'aspect_ratio': ['COMBO', {'options': ['1:1 (Square)', '2:3 (Portrait Photo)', '16:9 (Widescreen)']}],
    }}}
    node_catalog = {
        'Text': {'input': {}}, 'Sampler': {'input': {}}, 'EditSampler': {'input': {}},
        'CheckpointLoaderSimple': {'input': {'required': {'ckpt_name': [['alternate.safetensors']]}}},
        'LoraLoaderModelOnly': {'input': {'required': {'lora_name': ['COMBO', {'options': ['detail.safetensors']}]}}},
        'ResolutionSelector': resolution_catalog,
    }

    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        if self.path == '/upload/image':
            assert b'PNG fixture' in body
            type(self).uploaded = True
            result = {'name': 'uploaded.png', 'subfolder': 'studio'}
        else:
            data = json.loads(body)
            if self.path == '/prompt':
                type(self).queued.append(data['prompt'])
                result = {'prompt_id': str(len(self.queued))}
            elif self.path in ('/api/v1/generate', '/api/extra/generate/stream'):
                type(self).llm_requests.append(data)
                answer = (DESCRIPTION if data.get('images') and data['prompt'].startswith('Describe the visible scene')
                          else '```json\n{"positive":"slow camera push", "negative":"flicker"}\n```')
                if 'Original scene brief' in data['prompt'] and KITE_BRIEF in data['prompt']:
                    answer = json.dumps({'positive': KITE_MOTION, 'negative': 'flicker'})
                if data['prompt'].startswith('Make the smallest edit'):
                    answer = json.dumps({'changes': [{'find': 'long hair', 'replacement': 'a short blunt bob'}]})
                elif 'Question:\nHow is the hair styled?' in data['prompt']:
                    answer = 'The person has a short blunt bob.'
                elif 'Question:\nWhat color is the mug?' in data['prompt']:
                    answer = 'The mug is green.'
                if self.path.endswith('/stream'):
                    events = [f"data: {json.dumps({'token': chunk})}\n\n" for chunk in (answer[:20], answer[20:])]
                    return self.reply(''.join(events).encode(), 'text/event-stream')
                result = {'results': [{'text': answer}]}
            elif self.path == '/v1/chat/completions':
                if not self.chat_available:
                    self.send_error(404)
                    return
                type(self).llm_requests.append(data)
                user_content = data['messages'][-1]['content']
                if isinstance(user_content, list):
                    question = '\n'.join(part['text'] for part in user_content if part['type'] == 'text')
                    if 'Draft to check:' in question:
                        answer = 'The person on the mat supports the other person at the shoulders.'
                    elif 'Question:\nWhat color is the mug?' in question:
                        answer = 'The mug is green.'
                    else:
                        answer = ''
                    if answer:
                        if data.get('stream'):
                            event = {'choices': [{'delta': {'content': answer}}]}
                            return self.reply(f'data: {json.dumps(event)}\n\ndata: [DONE]\n\n'.encode(),
                                              'text/event-stream')
                        return self.reply(json.dumps({'choices': [{'message': {'content': answer}}]}).encode())
                routed_replies = {
                    'vision-a.kcpps': 'A green mug near a notebook.',
                    'vision-b.kcpps': 'An open notebook on a warmly lit table.',
                    'merger.kcpps': 'A blue mug beside an open notebook on a warmly lit table.',
                    'motion.kcpps': '{"positive":"The camera pans across the table.","negative":""}',
                }
                if data.get('model') in routed_replies:
                    return self.reply(json.dumps({'choices': [{'message': {'content': routed_replies[data['model']]}}]}).encode(),
                                      'application/json')
                if data.get('stream'):
                    chunks = (['Keep the cyclist centered. ', '\nSuggested prompt:\nA centered cyclist at dusk.']
                              if data['messages'][0]['role'] == 'system' and isinstance(data['messages'][-1]['content'], list)
                              else ['A moonlit forest.'])
                    events = [f"data: {json.dumps({'choices': [{'delta': {'content': chunk}}]})}\n\n" for chunk in chunks]
                    return self.reply((''.join(events) + 'data: [DONE]\n\n').encode(), 'text/event-stream')
                result = {'choices': [{'message': {'content': '{"positive":"moonlit forest","negative":""}'}}]}
            else:
                self.send_error(404)
                return
        self.reply(json.dumps(result).encode())

    def do_GET(self):
        if self.path == '/object_info':
            return self.reply(json.dumps(self.node_catalog).encode(), 'application/json')
        if self.path == '/object_info/ResolutionSelector':
            return self.reply(json.dumps({'ResolutionSelector': self.resolution_catalog}).encode(), 'application/json')
        if self.path == '/models/checkpoints':
            return self.reply(b'["alternate.safetensors"]', 'application/json')
        if self.path == '/models/loras':
            return self.reply(b'["detail.safetensors"]', 'application/json')
        if self.path.startswith('/view?') and self.headers.get('Range') == 'bytes=1-3':
            self.send_response(206)
            self.send_header('Content-Range', 'bytes 1-3/8')
            self.send_header('Content-Length', '3')
            self.end_headers()
            self.wfile.write(b'123')
            return
        if self.path.startswith('/view?'):
            return self.reply(b'PNG fixture')
        prompt_id = self.path.rsplit('/', 1)[-1]
        graph = self.queued[int(prompt_id) - 1]
        video = graph['2']['inputs']['image'] == 'studio/uploaded.png' and graph['2']['class_type'] != 'EditSampler'
        kind, name = ('gifs', 'video.mp4') if video else ('images', 'image.png')
        self.reply(json.dumps({prompt_id: {'status': {'completed': True}, 'outputs': {'9': {kind: [{'filename': name, 'type': 'output', 'subfolder': ''}]}}}}).encode())

    def reply(self, body, content_type=None):
        self.send_response(200)
        if content_type:
            self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def profile(video=False):
    return {'name': 'Test', 'kind': 'video' if video else 'image', 'instructions': 'cinematic', 'graph': {
        '1': {'class_type': 'Text', 'inputs': {'text': 'old', 'negative': 'old'}},
        '2': {'class_type': 'Sampler', 'inputs': {'seed': 1, 'image': 'old.png', 'connection': ['1', 0]}}},
        'bindings': {'positive': '1.text', 'negative': '1.negative', 'seed': '2.seed', **({'image': '2.image'} if video else {})}}


class PipelineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), MockService)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.url = f'http://127.0.0.1:{cls.server.server_port}'

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        MockService.queued = []
        MockService.llm_requests = []
        MockService.uploaded = False
        self.config = copy.deepcopy(app.DEFAULT)
        self.config.update(comfy_url=self.url, llm_url=self.url, workflows={'image': profile(), 'video': profile(True)})

    def test_complete_image_to_video_pipeline(self):
        payload = {'positive': 'a traveler', 'negative': 'blurry', 'idea': 'traveler', 'style': 'Anime', 'workflow': 'image', 'video_workflow': 'video', 'seed': 42}
        app.JOBS['test'] = {'id': 'test', 'state': 'running', 'request': payload}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)):
            app.run_job('test', self.config, payload)
            persisted = json.loads((Path(folder) / 'job-test.json').read_text())
        self.assertEqual(persisted['state'], 'complete', persisted)
        self.assertEqual(len(persisted['assets']), 2)
        self.assertTrue(MockService.uploaded)
        self.assertEqual(MockService.queued[0]['1']['inputs']['text'], 'a traveler')
        self.assertEqual(MockService.queued[1]['1']['inputs']['text'], 'slow camera push')
        self.assertEqual(MockService.queued[1]['1']['inputs']['negative'], 'flicker')
        self.assertEqual(MockService.queued[1]['2']['inputs']['image'], 'studio/uploaded.png')
        self.assertEqual(MockService.queued[1]['2']['inputs']['seed'], 42)
        self.assertEqual(self.config['workflows']['image']['graph']['1']['inputs']['text'], 'old')

    def test_beta_graph_runs_in_dependency_order_and_shares_assets_across_branches(self):
        graph = {'version': 1, 'name': 'Garden animation', 'nodes': [
            {'id': 'show', 'type': 'output', 'label': 'Final video'},
            {'id': 'motion', 'type': 'video', 'video_workflow': 'video', 'manual': True, 'text': 'wind', 'seed': 43},
            {'id': 'still', 'type': 'image', 'workflow': 'image', 'manual': True, 'seed': 42},
            {'id': 'prompt', 'type': 'text', 'text': 'a garden at dawn'},
            {'id': 'second', 'type': 'output', 'label': 'Still preview'},
        ], 'edges': [
            {'from': 'prompt', 'out': 'text', 'to': 'still', 'in': 'text'},
            {'from': 'still', 'out': 'image', 'to': 'motion', 'in': 'image'},
            {'from': 'motion', 'out': 'video', 'to': 'show', 'in': 'value'},
            {'from': 'still', 'out': 'image', 'to': 'second', 'in': 'value'},
        ]}
        job_id = 'abc123def4567890'
        run = {'mode': 'pipeline', 'graph': graph}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.object(app, 'JOBS', {}):
            inputs = app.pipeline_inputs(self.config, {'graph': graph})
            app.JOBS[job_id] = {'id': job_id, 'state': 'running', 'request': run}
            app.run_job(job_id, self.config, run, inputs)
            job = app.JOBS[job_id]
            self.assertEqual(job['state'], 'complete', job)
            self.assertEqual([asset['filename'] for asset in job['assets']], ['image.png', 'video.mp4'])
            self.assertEqual([asset['pipeline_node'] for asset in job['assets']], ['still', 'motion'])
            self.assertEqual(set(job['comfy_graphs']), {'still.workflow', 'motion.video_workflow'})
            self.assertEqual({output['label']: output['asset'] for output in job['pipeline_outputs']},
                             {'Still preview': 0, 'Final video': 1})
            self.assertEqual(MockService.queued[0]['1']['inputs']['text'], 'a garden at dawn')
            self.assertEqual(MockService.queued[1]['2']['inputs']['seed'], 43)
            self.assertTrue(MockService.uploaded)
            self.assertEqual(app.replay_setup(job_id, job)['request']['graph'], graph)

    def test_beta_graph_preserves_image_inputs_and_outputs_description(self):
        graph = {'version': 1, 'name': 'Describe', 'nodes': [
            {'id': 'upload', 'type': 'image_input'},
            {'id': 'describe', 'type': 'describe'},
            {'id': 'output', 'type': 'output', 'label': 'Description'},
        ], 'edges': [
            {'from': 'upload', 'out': 'image', 'to': 'describe', 'in': 'image'},
            {'from': 'describe', 'out': 'text', 'to': 'output', 'in': 'value'},
        ]}
        job_id = 'abc123def4567890'
        run = {'mode': 'pipeline', 'graph': graph, 'stream': True}
        png = b'\x89PNG\r\n\x1a\nPNG fixture'
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.object(app, 'JOBS', {}):
            saved = app.save_pipeline({'graph': graph})
            self.assertEqual(app.read_pipelines()[saved['id']], saved['graph'])
            inputs = app.pipeline_inputs(self.config, {'graph': graph, 'images': {'upload': base64.b64encode(png).decode()}})
            app.JOBS[job_id] = {'id': job_id, 'state': 'running', 'request': run}
            app.run_job(job_id, self.config, run, inputs)
            job = app.JOBS[job_id]
            self.assertEqual(job['state'], 'complete', job)
            self.assertEqual(job['pipeline_outputs'], [{'label': 'Description', 'text': DESCRIPTION}])
            self.assertEqual(app.replay_setup(job_id, job)['pipeline_inputs'], ['upload'])
            rerun = app.pipeline_inputs(self.config, {'graph': graph, 'image_source': job_id, 'saved_images': ['upload']})
            self.assertEqual(rerun[3]['upload'][1], png)
            with self.assertRaisesRegex(ValueError, 'Choose an input image'):
                app.pipeline_inputs(self.config, {'graph': graph, 'image_source': job_id, 'saved_images': []})
            app.delete_result(self.config, job_id)
            self.assertFalse(app.pipeline_input_path(job_id, 'upload', '.png').exists())

    def test_pipeline_result_restores_its_workflow_after_the_library_copy_is_removed(self):
        graph = {'version': 1, 'name': 'Saved stills', 'nodes': [
            {'id': 'first', 'type': 'image', 'workflow': 'image', 'manual': True, 'text': 'A kite'},
            {'id': 'second', 'type': 'image', 'workflow': 'image', 'manual': True, 'text': 'A tree'},
        ], 'edges': []}
        old = {'request': {'mode': 'pipeline', 'graph': graph}}
        self.assertTrue(app.replay_setup('0' * 16, old)['legacy'])
        self.config['workflows']['image']['graph']['2']['inputs']['custom'] = 'original setting'

        def wait_for_result(url, job_id):
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline:
                jobs = app.request(url, '/api/jobs')
                job = next(job for job in jobs if job['id'] == job_id)
                if job['state'] not in ('queued', 'running'):
                    self.assertEqual(job['state'], 'complete', job)
                    self.assertNotIn('pipeline_workflow_snapshots', job)
                    return
                time.sleep(.02)
            self.fail('Pipeline did not finish.')

        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', {}), patch.object(app, 'PENDING_JOBS', {}):
            app.save_config(self.config)
            with ThreadingHTTPServer(('127.0.0.1', 0), app.Handler) as server:
                threading.Thread(target=server.serve_forever, daemon=True).start()
                try:
                    url = f'http://127.0.0.1:{server.server_port}'
                    headers = {'X-GenTool-Token': app.TOKEN}
                    run = app.request(url, '/api/pipeline-run', {'graph': graph}, headers=headers)
                    wait_for_result(url, run['id'])
                    self.config['workflows'].pop('image')
                    app.save_config(self.config)
                    saved = app.request(url, '/api/result-setup', {'job': run['id']}, headers=headers)
                    self.assertFalse(saved['legacy'])
                    self.assertEqual(len(saved['profiles']), 1)
                    archived_graph = saved['request']['graph']
                    archived_id, = saved['profiles']
                    self.assertEqual(saved['profiles'][archived_id]['workflow_id'], 'image')
                    self.assertEqual({node['workflow'] for node in archived_graph['nodes']}, {archived_id})
                    replay = app.request(url, '/api/pipeline-run', {'graph': archived_graph}, headers=headers)
                    wait_for_result(url, replay['id'])
                    replayed = app.request(url, '/api/result-setup', {'job': replay['id']}, headers=headers)
                    replay_id, = replayed['profiles']
                    self.assertNotEqual(replay_id, archived_id)
                    self.assertEqual(replayed['profiles'][replay_id]['workflow_id'], 'image')
                    self.assertEqual([node['2']['inputs']['custom'] for node in MockService.queued], ['original setting'] * 4)
                finally:
                    server.shutdown()

    def test_beta_graph_rejects_invalid_connections(self):
        graph = {'version': 1, 'name': 'Invalid', 'nodes': [{'id': 'a', 'type': 'image'}, {'id': 'b', 'type': 'image'}],
                 'edges': [{'from': 'a', 'out': 'prompt', 'to': 'b', 'in': 'text'},
                           {'from': 'b', 'out': 'prompt', 'to': 'a', 'in': 'text'}]}
        with self.assertRaisesRegex(ValueError, 'loop'):
            app.validate_pipeline(graph)
        graph['edges'][1]['out'] = 'image'
        with self.assertRaisesRegex(ValueError, 'same type'):
            app.validate_pipeline(graph)

    def test_two_vision_model_routes_and_text_consolidation_reach_video(self):
        self.config['model_profiles'] = {
            name: {'name': name, 'provider': 'kobold_router', 'llm_url': self.url, 'model': name + '.kcpps'}
            for name in ('vision-a', 'vision-b', 'merger', 'motion')
        }
        self.config['workflows']['video']['text_model'] = 'motion'
        self.config['llm_vision'] = True
        graph = {'version': 1, 'name': 'Two descriptions to video', 'nodes': [
            {'id': 'source', 'type': 'image_input', 'notes': 'The mug is blue.'},
            {'id': 'a', 'type': 'describe', 'model_profile': 'vision-a'},
            {'id': 'b', 'type': 'describe', 'vision_model': 'vision-b'},
            {'id': 'merge', 'type': 'combine', 'text_model': 'merger', 'rules': 'Prioritize the visible setting.'},
            {'id': 'video', 'type': 'video', 'video_workflow': 'video', 'text': 'Pan slowly.'},
        ], 'edges': [
            {'from': 'source', 'out': 'image', 'to': 'a', 'in': 'image'},
            {'from': 'source', 'out': 'image', 'to': 'b', 'in': 'image'},
            {'from': 'a', 'out': 'text', 'to': 'merge', 'in': 'text_a'},
            {'from': 'b', 'out': 'text', 'to': 'merge', 'in': 'text_b'},
            {'from': 'source', 'out': 'notes', 'to': 'merge', 'in': 'notes'},
            {'from': 'source', 'out': 'image', 'to': 'video', 'in': 'image'},
            {'from': 'merge', 'out': 'text', 'to': 'video', 'in': 'description'},
        ]}
        job_id = 'abc123def4567890'
        run = {'mode': 'pipeline', 'graph': graph, 'stream': True}
        encoded = base64.b64encode(b'\x89PNG\r\n\x1a\nPNG fixture').decode()
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.object(app, 'JOBS', {}):
            inputs = app.pipeline_inputs(self.config, {'graph': graph, 'images': {'source': encoded}})
            app.JOBS[job_id] = {'id': job_id, 'state': 'running', 'request': run}
            app.run_job(job_id, self.config, run, inputs)
            job = app.JOBS[job_id]
            self.assertEqual(job['state'], 'complete', job)
            a, b, merge, motion = MockService.llm_requests
            self.assertEqual([req['model'] for req in (a, b, merge, motion)],
                             ['vision-a.kcpps', 'vision-b.kcpps', 'merger.kcpps', 'motion.kcpps'])
            for req in (a, b):
                self.assertEqual(req['messages'][0]['content'][1]['image_url']['url'], 'data:image/png;base64,' + encoded)
                self.assertNotIn('The mug is blue.', req['messages'][0]['content'][0]['text'])
            merged_input = merge['messages'][0]['content']
            self.assertIn('A green mug near a notebook.', merged_input)
            self.assertIn('An open notebook on a warmly lit table.', merged_input)
            self.assertIn('Prioritize the visible setting.', merged_input)
            self.assertIn('source of truth if a vision description conflicts', merged_input)
            self.assertIn('Human must-keep details:\nThe mug is blue.', merged_input)
            self.assertIn(job['pipeline_records']['merge']['description'], motion['messages'][0]['content'])
            self.assertIn('Pan slowly.', motion['messages'][0]['content'])
            self.assertEqual(MockService.queued[0]['2']['inputs']['image'], 'studio/uploaded.png')
            self.assertEqual(job['assets'][0]['filename'], 'video.mp4')
            steps = app.generation_inputs(job)['pipeline_steps']
            self.assertEqual(steps['merge']['inputs']['text_a'], {'text': 'A green mug near a notebook.', 'from': 'a', 'port': 'text'})
            self.assertEqual(steps['merge']['inputs']['notes']['text'], 'The mug is blue.')
            self.assertEqual(steps['video']['inputs']['image']['input'], 'source')
            self.assertEqual(steps['merge']['outputs']['text']['text'], steps['video']['inputs']['description']['text'])
            self.assertEqual(steps['video']['outputs']['video'], {'asset': 0})

    def test_saved_two_vision_model_pipeline_recreates_the_original_image(self):
        self.config['model_profiles'] = {
            name: {'name': name, 'provider': 'kobold_router', 'llm_url': self.url, 'model': name + '.kcpps'}
            for name in ('vision-a', 'vision-b', 'merger')
        }
        edit = profile(True)
        edit['kind'] = 'edit'
        edit['graph']['2']['class_type'] = 'EditSampler'
        self.config['workflows']['edit'] = edit
        job_id = 'abc123def4567890'
        encoded = base64.b64encode(b'\x89PNG\r\n\x1a\nPNG fixture').decode()
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.object(app, 'JOBS', {}):
            collection = app.read_pipelines()
            self.assertEqual(list(collection), [app.STARTER_PIPELINE_ID])
            graph = collection[app.STARTER_PIPELINE_ID]
            nodes = {node['id']: node for node in graph['nodes']}
            nodes['first']['model_profile'] = 'vision-a'
            nodes['second']['model_profile'] = 'vision-b'
            nodes['merge']['model_profile'] = 'merger'
            nodes['source']['notes'] = 'The mug is blue.'
            nodes['recreate']['edit_workflow'] = 'edit'
            app.save_pipeline({'id': app.STARTER_PIPELINE_ID, 'graph': graph})
            self.assertEqual(app.read_pipelines()[app.STARTER_PIPELINE_ID], graph)
            run = {'mode': 'pipeline', 'graph': graph}
            inputs = app.pipeline_inputs(self.config, {'graph': graph, 'images': {'source': encoded}})
            app.JOBS[job_id] = {'id': job_id, 'state': 'running', 'request': run}
            app.run_job(job_id, self.config, run, inputs)
            job = app.JOBS[job_id]
            self.assertEqual(job['state'], 'complete', job)
            self.assertEqual([item['model'] for item in MockService.llm_requests],
                             ['vision-a.kcpps', 'vision-b.kcpps', 'merger.kcpps'])
            self.assertIn('The mug is blue.', MockService.llm_requests[-1]['messages'][0]['content'])
            self.assertEqual(MockService.queued[0]['2']['inputs']['image'], 'studio/uploaded.png')
            self.assertEqual(MockService.queued[0]['1']['inputs']['text'], job['pipeline_records']['merge']['description'])
            self.assertEqual(job['pipeline_outputs'], [{'label': 'Recreated image', 'asset': 0}])

    def test_model_profiles_support_workflow_defaults_and_overrides(self):
        self.config['model_profiles'] = {
            'a': {'name': 'Vision A', 'provider': 'kobold', 'llm_url': self.url},
            'b': {'name': 'Vision B', 'provider': 'kobold_router', 'llm_url': self.url, 'model': 'vision-b.kcpps'},
        }
        app.validate_model_profiles(self.config['model_profiles'])
        image = ('image/png', b'\x89PNG\r\n\x1a\nPNG fixture')
        self.assertEqual(app.describe_image(self.config, image, profile={'vision_model': 'a'}), DESCRIPTION)
        self.assertIn('images', MockService.llm_requests[-1])
        self.assertEqual(app.describe_image(self.config, image, {'vision_model': 'b'}, profile={'vision_model': 'a'}),
                         'An open notebook on a warmly lit table.')
        self.assertEqual(MockService.llm_requests[-1]['model'], 'vision-b.kcpps')

    def test_model_profile_routes_text_and_images_and_overrides_split_defaults(self):
        self.config['model_profiles'] = {
            'vision': {'name': 'Vision', 'provider': 'kobold_router', 'llm_url': self.url,
                       'model': 'vision-a.kcpps', 'vision': True},
            'text': {'name': 'Text', 'provider': 'kobold_router', 'llm_url': self.url,
                     'model': 'merger.kcpps', 'vision': False},
        }
        defaults = {'text_model': 'text', 'vision_model': 'text'}
        selected = {'model_profile': 'vision'}
        resolved = app.model_selections(self.config, selected, defaults)
        self.assertTrue(app.vision_enabled(resolved))
        app.llm_completion(resolved, 'Write a prompt.', None)
        image = ('image/png', b'PNG fixture')
        app.describe_image(self.config, image, selected, profile=defaults)
        self.assertEqual([request['model'] for request in MockService.llm_requests], ['vision-a.kcpps'] * 2)
        self.assertIsInstance(MockService.llm_requests[0]['messages'][0]['content'], str)
        self.assertEqual(MockService.llm_requests[1]['messages'][0]['content'][1]['type'], 'image_url')
        self.assertTrue(app.vision_enabled(app.model_selections(self.config, {}, selected)))
        text_only = {'model_profile': 'text'}
        self.assertFalse(app.vision_enabled(app.model_selections(self.config, text_only, selected)))
        with self.assertRaisesRegex(ValueError, 'vision enabled'):
            app.describe_image(self.config, image, text_only, profile=selected)

    def test_uploaded_image_goes_directly_to_video_with_vision(self):
        png = b'\x89PNG\r\n\x1a\nPNG fixture'
        encoded = base64.b64encode(png).decode()
        for provider in ('kobold', 'openai'):
            with self.subTest(provider=provider):
                self.config.update(llm_vision=True, provider=provider,
                                   llm_url=self.url + ('/v1' if provider == 'openai' else ''))
                MockService.queued = []
                payload = {'mode': 'video', 'video_workflow': 'video', 'reference_image': encoded,
                           'video_instructions': 'Keep the horizon steady.'}
                reference = app.generation_input(self.config, payload)
                self.assertNotIn('reference_image', payload)
                app.JOBS['direct'] = {'id': 'direct', 'state': 'running', 'request': payload}
                with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)):
                    app.run_job('direct', self.config, payload, reference)
                    job = json.loads((Path(folder) / 'job-direct.json').read_text())
                self.assertEqual(job['state'], 'complete', job)
                self.assertEqual([a['filename'] for a in job['assets']], ['video.mp4'])
                self.assertEqual(len(MockService.queued), 1)
                self.assertEqual(MockService.queued[0]['2']['inputs']['image'], 'studio/uploaded.png')
                llm_request = MockService.llm_requests[-1]
                if provider == 'kobold':
                    self.assertEqual(llm_request['images'], [encoded])
                    self.assertIn('Keep the horizon steady.', llm_request['prompt'])
                else:
                    content = llm_request['messages'][0]['content']
                    self.assertEqual(content[1]['image_url']['url'], 'data:image/png;base64,' + encoded)
                    self.assertIn('Keep the horizon steady.', content[0]['text'])

    def test_still_and_direct_video_can_use_manual_prompts_without_llm(self):
        encoded = base64.b64encode(b'\x89PNG\r\n\x1a\nPNG fixture').decode()
        for payload in ({'mode': 'image', 'workflow': 'image', 'positive': 'apple'},
                        {'mode': 'video', 'video_workflow': 'video', 'positive': 'pan right', 'reference_image': encoded}):
            reference = app.generation_input(self.config, payload)
            app.JOBS['manual'] = {'id': 'manual', 'state': 'running', 'request': payload}
            with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)):
                app.run_job('manual', self.config, payload, reference)
            self.assertEqual(app.JOBS['manual']['state'], 'complete')
        self.assertEqual([graph['1']['inputs']['text'] for graph in MockService.queued], ['apple', 'pan right'])
        self.assertEqual(MockService.llm_requests, [])

    def test_revise_saved_result_and_animate_the_revision(self):
        edit = profile(True)
        edit.update(kind='edit', instructions='Use concrete visual wording.', edit_format='instructions')
        edit['graph']['2']['class_type'] = 'EditSampler'
        self.config['workflows']['edit'] = edit
        original = {'id': 'original', 'state': 'complete', 'image_prompt': 'a red coat',
                    'assets': [{'kind': 'images', 'filename': 'original.png', 'type': 'output'}]}
        jobs = {'original': original}
        payload = {'mode': 'edit', 'edit_workflow': 'edit', 'idea': 'Make the coat blue',
                   'source': {'job': 'original', 'asset': 0}}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.object(app, 'JOBS', jobs):
            reference = app.generation_input(self.config, payload)
            jobs['edit'] = {'id': 'edit', 'state': 'running', 'request': payload}
            app.run_job('edit', self.config, payload, reference)
            self.assertEqual(jobs['edit']['state'], 'complete', jobs['edit'])
            self.assertEqual(jobs['original']['assets'][0]['filename'], 'original.png')
            self.assertEqual(MockService.queued[0]['2']['inputs']['image'], 'studio/uploaded.png')
            self.assertEqual(jobs['edit']['revision_original_prompt'], 'a red coat')
            self.assertEqual(jobs['edit']['revision_edit_request'], 'Make the coat blue')
            restored = app.replay_setup('edit', jobs['edit'])
            self.assertEqual(restored['request']['idea'], 'Make the coat blue')
            self.assertEqual(restored['revision_prompt'], MockService.queued[0]['1']['inputs']['text'])
            prompt = MockService.llm_requests[-1]['prompt']
            for expected in ('Make the coat blue', 'a red coat'):
                self.assertIn(expected, prompt)
            self.assertNotIn('Use concrete visual wording.', prompt)
            self.config['llm_vision'] = True
            first_description = jobs['edit']['revision_prompt']
            second = {'mode': 'edit', 'edit_workflow': 'edit', 'idea': 'Add a hat',
                      'source': {'job': 'edit', 'asset': 0}}
            reference = app.generation_input(self.config, second)
            jobs['second'] = {'id': 'second', 'state': 'running', 'request': second}
            app.run_job('second', self.config, second, reference)
            self.assertEqual(jobs['second']['state'], 'complete', jobs['second'])
            self.assertEqual(jobs['second']['revision_original_prompt'], first_description)
            second_request = MockService.llm_requests[-1]
            self.assertNotIn('images', second_request)
            self.assertNotIn('Make the coat blue', second_request['prompt'])
            self.assertIn('Original description:\n' + first_description, second_request['prompt'])
            self.assertIn('User revision request:\nAdd a hat', second_request['prompt'])
            animate = {'mode': 'video', 'video_workflow': 'video', 'positive': 'pan left',
                       'source': {'job': 'edit', 'asset': 0}}
            reference = app.generation_input(self.config, animate)
            jobs['animate'] = {'id': 'animate', 'state': 'running', 'request': animate}
            app.run_job('animate', self.config, animate, reference)
            self.assertEqual(jobs['animate']['state'], 'complete', jobs['animate'])
            self.assertEqual(jobs['animate']['assets'][0]['filename'], 'video.mp4')

    def test_openai_compatible_and_negative_disabled(self):
        self.config.update(provider='openai', llm_url=self.url + '/v1')
        result = app.llm(self.config, 'forest', 'Realistic', '', False)
        self.assertEqual(result, {'positive': 'moonlit forest', 'negative': ''})

    def test_animate_from_saved_prompt_records_the_exact_message_and_llm(self):
        source_id = 'ab' * 8
        job_id = 'cd' * 8
        prompt = 'A woman in a red coat walking down a rainy street.'
        self.config['workflows']['video']['instructions'] = 'Use a slow camera move.'
        self.config['model_profiles'] = {
            'writer': {'name': 'Motion writer', 'provider': 'kobold', 'llm_url': self.url, 'vision': False},
        }
        self.config['workflows']['video']['model_profile'] = 'writer'
        payload = {'mode': 'video', 'video_workflow': 'video', 'use_original_prompt': True,
                   'idea': '', 'source': {'job': source_id, 'asset': 0}}
        source = {'assets': [{'filename': 'image.png', 'kind': 'images'}], 'image_prompt': prompt}
        result = {'id': job_id, 'state': 'running', 'request': payload}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', {source_id: source, job_id: result}):
            reference = app.generation_input(self.config, payload)
            app.run_job(job_id, self.config, payload, reference)
            self.assertEqual(result['state'], 'complete', result)
            sent = MockService.llm_requests[-1]['prompt']
            for text in (prompt, 'Use a slow camera move.', 'infer a natural continuation'):
                self.assertIn(text, sent)
            self.assertEqual(result['video_llm_message'],
                             {'text': sent, 'profile': 'Motion writer', 'image_attached': False})
            self.assertEqual(result['video_prompts']['positive'], MockService.queued[-1]['1']['inputs']['text'])
            restored = app.replay_setup(job_id, result)
            self.assertEqual(restored['reference_prompt'], prompt)
            self.assertTrue(restored['request']['use_original_prompt'])
            preview = app.workflow_prompt(self.config, {**payload, 'llm_templates': {'video': '{{idea}}'}},
                                          self.config['workflows']['video'], prompt, preview=True)
            self.assertIn(prompt, preview['prompt'])

    def test_video_proxy_preserves_the_requested_byte_range(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), app.Handler)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with patch.object(app, 'read_config', return_value=self.config):
                url = f'http://127.0.0.1:{server.server_port}/api/media?filename=clip.mp4'
                request = urllib.request.Request(url, headers={'Range': 'bytes=1-3'})
                with urllib.request.urlopen(request, timeout=3) as response:
                    self.assertEqual(response.status, 206)
                    self.assertEqual(response.headers['Content-Range'], 'bytes 1-3/8')
                    self.assertEqual(response.read(), b'123')
        finally:
            server.shutdown()
            server.server_close()

    def test_comparison_queues_serially_and_records_submitted_seed(self):
        self.config['workflows']['second'] = profile()
        self.config['workflows']['second']['bindings'].pop('seed')
        group, runs = app.comparison_runs(self.config, {
            'idea': 'A red kite', 'exact_prompt': True, 'seed_mode': 'shared', 'seed': '18446744073709551615',
            'rows': [{'workflow': 'image'}, {'workflow': 'second'}],
        })
        first_started, resume = threading.Event(), threading.Event()
        original_runner = app.run_job

        def wait_on_first(job_id, config, payload, reference):
            if payload['comparison_index'] == 0:
                first_started.set()
                resume.wait(3)
            original_runner(job_id, config, payload, reference)

        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', {}), patch.object(app, 'PENDING_JOBS', {}), \
                patch.object(app, 'run_job', side_effect=wait_on_first):
            first, second = app.enqueue_jobs(runs)
            try:
                self.assertTrue(first_started.wait(2))
                self.assertEqual(app.JOBS[first]['state'], 'running')
                self.assertEqual(app.JOBS[second]['state'], 'queued')
                self.assertFalse(MockService.queued)
            finally:
                resume.set()
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline and app.JOBS[second]['state'] != 'complete':
                time.sleep(.02)
            self.assertEqual(app.JOBS[second]['state'], 'complete', app.JOBS[second])
            self.assertEqual(app.JOBS[first]['render_seeds'], {'workflow': ['18446744073709551615']})
            self.assertEqual(app.JOBS[second]['render_seeds'], app.JOBS[first]['render_seeds'])
            self.assertEqual(app.JOBS[second]['request']['comparison'], group)
            self.assertEqual([item['1']['inputs']['text'] for item in MockService.queued], ['A red kite'] * 2)
            self.assertFalse(MockService.llm_requests)

    def test_prompt_comparison_only_changes_the_positive_prompt(self):
        self.config['workflows']['image']['bindings'].pop('seed')
        idea = '  A red mug next to a notebook  '
        payload = {'comparison_type': 'prompt', 'workflow': 'image', 'idea': idea,
                   'seed': '18446744073709551615', 'image_prompt_style': 'krea-2'}
        group, runs = app.comparison_runs(self.config, payload)
        jobs = {}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.object(app, 'JOBS', jobs):
            for index, (config, run, reference) in enumerate(runs):
                self.assertEqual(run['comparison'], group)
                key = str(index) * 16
                jobs[key] = {'id': key, 'state': 'running', 'request': run}
                app.run_job(key, config, run, reference)
                self.assertEqual(jobs[key]['state'], 'complete', jobs[key])
        exact, enhanced = MockService.queued
        self.assertEqual(exact['2']['inputs']['seed'], 2**64 - 1)
        self.assertEqual(exact['1']['inputs']['text'], idea)
        self.assertEqual(enhanced['1']['inputs']['text'], 'A moonlit forest.')
        self.assertEqual(exact['1']['inputs']['negative'], '')
        exact['1']['inputs']['text'] = enhanced['1']['inputs']['text']
        self.assertEqual(exact, enhanced)
        self.assertEqual(len(MockService.llm_requests), 1)

    def test_lora_stack_reorders_adds_and_bypasses_standard_loaders(self):
        image = profile()
        graph = image['graph']
        graph['base'] = {'class_type': 'CheckpointLoaderSimple', 'inputs': {}}
        for key, previous, name in [('one', 'base', 'first'), ('two', 'one', 'second')]:
            graph[key] = {'class_type': 'LoraLoaderModelOnly',
                          'inputs': {'model': [previous, 0], 'lora_name': name, 'strength_model': 1}}
        graph['2']['inputs']['model'] = ['two', 0]
        graph['spare'] = {'class_type': 'LoraLoader', 'inputs': {'lora_name': 'unused'}}
        stack = [{'lora_name': name, 'strength_model': .75} for name in ('second', 'new')]
        changed = app.apply_lora_stack(image, stack, ['new'])
        chain, _ = app.lora_chain(changed['graph'])
        self.assertEqual([changed['graph'][key]['inputs']['lora_name'] for key in chain], ['second', 'new'])
        self.assertEqual(changed['graph']['2']['inputs']['model'], [chain[-1], 0])
        self.assertEqual(app.apply_lora_stack(image, [], [])['graph']['2']['inputs']['model'], ['base', 0])
        self.assertEqual(graph['2']['inputs']['model'], ['two', 0])
        with self.assertRaisesRegex(ValueError, 'connected ComfyUI'):
            app.apply_lora_stack(image, stack, [])

    def test_first_lora_can_be_inserted_with_one_clear_model_source(self):
        image = profile()
        graph = image['graph']
        graph['base'] = {'class_type': 'UNETLoader', 'inputs': {'unet_name': 'model.safetensors'}}
        graph['spare'] = {'class_type': 'LoraLoaderModelOnly', 'inputs': {'lora_name': 'unused'}}
        graph['2']['inputs']['model'] = ['base', 0]
        stack = [{'lora_name': 'detail.safetensors', 'strength_model': .5}]
        changed = app.apply_lora_stack(image, stack, ['detail.safetensors'])['graph']
        chain, lanes = app.lora_chain(changed)
        self.assertEqual(lanes, ('model',))
        self.assertEqual(changed['2']['inputs']['model'], [chain[0], 0])
        self.assertEqual(changed[chain[0]]['inputs'], {**stack[0], 'model': ['base', 0]})
        self.assertEqual(graph['2']['inputs']['model'], ['base', 0])

    def test_lora_folder_setup_writes_comfyui_search_path_and_can_reopen(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder) / 'data'):
            loras = Path(folder) / 'my LoRAs'
            loras.mkdir()
            self.assertEqual(app.comfy_lora_folder('read')['folder'], '')
            with self.assertRaisesRegex(ValueError, 'existing folder'):
                app.comfy_lora_folder('save', str(loras / 'missing'))
            result = app.comfy_lora_folder('save', str(loras))
            self.assertEqual(result['folder'], str(loras.resolve()))
            self.assertIn('--extra-model-paths-config ', result['launch_arg'])
            self.assertEqual(app.comfy_lora_folder('read'), result)
            saved = json.loads((app.DATA / 'comfy-lora-path.yaml').read_text('utf-8'))
            self.assertEqual(saved, {'gentool_loras': {'loras': str(loras.resolve())}})

    def test_model_and_lora_overrides_are_submitted_together(self):
        image = self.config['workflows']['image']
        graph = image['graph']
        graph['base'] = {'class_type': 'CheckpointLoaderSimple', 'inputs': {'ckpt_name': 'original.safetensors'}}
        graph['lora'] = {'class_type': 'LoraLoaderModelOnly', 'inputs': {
            'model': ['base', 0], 'lora_name': 'original-lora.safetensors', 'strength_model': 1,
        }}
        graph['2']['inputs']['model'] = ['lora', 0]
        graph['ratio'] = {'class_type': 'ResolutionSelector', 'inputs': {
            'aspect_ratio': '2:3 (Portrait Photo)', 'megapixels': 3.0, 'multiple': 8,
        }}
        graph['2']['inputs'].update(width=['ratio', 0], height=['ratio', 1])
        slots = app.resolution_slots(image, self.url)
        self.assertIn('16:9 (Widescreen)', slots['ratio']['choices'])
        with self.assertRaisesRegex(ValueError, 'aspect ratio listed'):
            app.apply_resolution_choices(image, {'ratio': '5:7'}, slots)
        payload = {
            'mode': 'image', 'workflow': 'image', 'positive': 'A mug',
            'model_overrides': {'workflow': {'base': 'alternate.safetensors'}},
            'lora_overrides': {'workflow': [{'lora_name': 'detail.safetensors', 'strength_model': .5}]},
            'resolution_overrides': {'workflow': {'ratio': '16:9 (Widescreen)'}},
        }
        result = {'id': 'model', 'state': 'running', 'request': payload}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', {'model': result}):
            reference = app.generation_input(self.config, payload)
            app.verify_run_dependencies([(self.config, payload, reference)])
            app.run_job('model', self.config, payload, reference)
        self.assertEqual(result['state'], 'complete', result)
        sent = MockService.queued[-1]
        self.assertEqual(sent['base']['inputs']['ckpt_name'], 'alternate.safetensors')
        lora = sent[sent['2']['inputs']['model'][0]]['inputs']
        self.assertEqual(lora['model'], ['base', 0])
        self.assertEqual(lora['lora_name'], 'detail.safetensors')
        self.assertEqual(result['render_models']['workflow'][0]['current'], 'alternate.safetensors')
        self.assertEqual(sent['ratio']['inputs'], {**graph['ratio']['inputs'], 'aspect_ratio': '16:9 (Widescreen)'})
        self.assertEqual(sent['2']['inputs']['height'], ['ratio', 1])
        self.assertEqual(result['render_aspect_ratios']['workflow'], ['16:9 (Widescreen)'])
        self.assertEqual(graph['base']['inputs']['ckpt_name'], 'original.safetensors')
        with self.assertRaisesRegex(ValueError, 'installed model'):
            app.apply_model_choices(image, {'base': 'missing.safetensors'}, {'checkpoints': []})

    def test_workflow_check_and_chain_preflight_report_missing_dependencies_before_queue(self):
        video = self.config['workflows']['video']
        video['name'] = 'Animate still'
        video['graph']['3'] = {'class_type': 'MissingVideoNode', 'inputs': {}}
        video['graph']['4'] = {'class_type': 'CheckpointLoaderSimple', 'inputs': {'ckpt_name': 'missing.safetensors'}}
        video['graph']['5'] = {'class_type': 'LoraLoaderModelOnly',
                               'inputs': {'lora_name': 'missing-lora.safetensors', 'model': ['4', 0]}}
        video['graph']['6'] = {'class_type': 'LoraLoaderModelOnly',
                               'inputs': {'lora_name': 'unused-missing-lora.safetensors'}}
        video['graph']['2']['inputs']['model'] = ['5', 0]
        payload = {'mode': 'chain', 'idea': 'A kite on a beach', 'workflow': 'image', 'video_workflow': 'video'}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', {}), patch.object(app, 'PENDING_JOBS', {}):
            app.save_config(self.config)
            with ThreadingHTTPServer(('127.0.0.1', 0), app.Handler) as server:
                threading.Thread(target=server.serve_forever, daemon=True).start()
                try:
                    url = f'http://127.0.0.1:{server.server_port}'
                    headers = {'X-GenTool-Token': app.TOKEN}
                    result = app.request(url, '/api/workflow-check', video, headers=headers)
                    self.assertTrue(result['available'])
                    self.assertEqual(len(result['issues']), 3)
                    with self.assertRaisesRegex(ValueError, r'Animate still.*MissingVideoNode.*missing\.safetensors.*missing-lora\.safetensors'):
                        app.request(url, '/api/generate', payload, headers=headers)
                    self.assertFalse(app.JOBS or app.PENDING_JOBS or MockService.queued or MockService.llm_requests)
                finally:
                    server.shutdown()

    def test_workflow_check_handles_an_unavailable_catalog(self):
        run = {'mode': 'image', 'workflow': 'image', 'positive': 'A blue mug'}
        with patch.object(app, 'request', return_value={}):
            self.assertEqual(app.check_workflow_dependencies(self.url, [self.config['workflows']['image']]),
                             {'available': False, 'issues': []})
            app.verify_run_dependencies([(self.config, run, None)])

    def test_prompt_remix_preserves_workflow_context_and_returns_alternatives(self):
        payload = {'action': 'remix', 'prompt': 'A cyclist alone at dusk', 'workflow': 'image'}
        reply = {'reply': 'Three settings', 'variants': ['Desert ride', 'Night market', 'Mountain pass']}
        with patch.object(app, 'llm_completion', return_value=json.dumps(reply)) as complete:
            self.assertEqual(app.assist_prompt(self.config, payload), reply)
        self.assertIn(payload['prompt'], complete.call_args.args[1])
        self.assertIn('cinematic', complete.call_args.args[1])

    def test_kobold_prompt_help_sends_chat_turns_and_reports_empty_replies(self):
        payload = {'action': 'chat', 'prompt': 'A cyclist alone at dusk', 'workflow': 'image', 'turns': [
            {'role': 'user', 'text': 'The shot is too wide.'},
            {'role': 'assistant', 'text': 'Try tighter framing.'},
            {'role': 'user', 'text': 'Keep both wheels visible.'},
        ]}
        self.config['provider'] = 'kobold'
        result = app.assist_prompt(self.config, payload)
        self.assertTrue(result['reply'])
        messages = MockService.llm_requests[-1]['messages']
        self.assertEqual([item['role'] for item in messages], ['system', 'user', 'assistant', 'user'])
        self.assertIn(payload['prompt'], messages[1]['content'])
        self.assertIn('cinematic', messages[1]['content'])
        self.assertEqual(messages[-1]['content'], 'Keep both wheels visible.')
        with patch.object(app, 'llm_completion', return_value=''):
            with self.assertRaisesRegex(ValueError, 'before sending any text'):
                app.assist_prompt(self.config, payload)

    def test_remix_accepts_numbered_alternates(self):
        payload = {'action': 'remix', 'prompt': 'A cyclist alone at dusk', 'workflow': 'image'}
        with patch.object(app, 'llm_completion', return_value='1. Desert ride\n2. Night market\n3. Mountain pass'):
            self.assertEqual(app.assist_prompt(self.config, payload)['variants'],
                             ['Desert ride', 'Night market', 'Mountain pass'])

    def test_prompt_help_streams_advice_and_attaches_result_for_vision(self):
        result = {'assets': [{'kind': 'images', 'filename': 'bike.png', 'type': 'output'}]}
        payload = {'action': 'chat', 'prompt': 'A cyclist at dusk', 'source': {'job': 'bike', 'asset': 0},
                   'turns': [{'role': 'user', 'text': 'How do I center the cyclist?'}]}
        png = b'\x89PNG\r\n\x1a\nfixture'
        with patch.object(app, 'JOBS', {'bike': result}), patch.object(app, 'read_frame', return_value=(png, '.png')) as load:
            text_only = app.assist_prompt(self.config, payload)
            self.assertFalse(text_only['image_attached'])
            load.assert_not_called()
            self.config['llm_vision'] = True
            chunks = []
            advice = app.assist_prompt(self.config, payload, chunks.append)
        self.assertTrue(advice['image_attached'])
        self.assertEqual(len(chunks), 2)
        self.assertEqual(advice['reply'], 'Keep the cyclist centered.')
        self.assertEqual(advice['variants'], ['A centered cyclist at dusk.'])
        content = MockService.llm_requests[-1]['messages'][-1]['content']
        self.assertIn(payload['turns'][0]['text'], content[0]['text'])
        self.assertEqual(content[1]['image_url']['url'], 'data:image/png;base64,' + base64.b64encode(png).decode())

    def test_uploaded_image_question_focuses_only_on_user_request(self):
        image = b'\x89PNG\r\n\x1a\nfixture'
        payload = {'action': 'chat', 'prompt': '', 'reference_image': base64.b64encode(image).decode(),
                   'turns': [{'role': 'user', 'text': 'Describe only the person’s pose.'}]}
        with self.assertRaisesRegex(ValueError, 'vision-capable'):
            app.assist_prompt(self.config, payload)
        self.config['llm_vision'] = True
        with patch.object(app, 'llm_completion', return_value='The person is seated with both feet on the floor.') as complete:
            result = app.assist_prompt(self.config, payload)
        self.assertTrue(result['image_attached'])
        self.assertEqual(result['variants'], [])
        self.assertEqual(complete.call_args.args[2], ('image/png', image))
        self.assertIn('answer only that question', complete.call_args.kwargs['messages'][0]['content'])

    def test_prompt_writer_retries_copied_idea_and_imperative_edit(self):
        rough = 'the jacket is red and the woman is next to a car and it is raining softly'
        rewritten = 'A woman in a red jacket stands beside a car in a light rain.'
        cases = [
            (rough, rough, rewritten, {}),
            ('Give the person a swept-back haircut', 'Give her a swept-back haircut.',
             'A woman in a red jacket has a swept-back haircut.', {'image_prompt': rewritten, 'edit': True}),
            ('Create a natural continuation', rewritten,
             'The woman lifts her hood and walks around the car.', {'image_prompt': rewritten, 'video': True, 'auto_motion': True}),
        ]
        for idea, rejected, accepted, options in cases:
            with self.subTest(options=options), patch.object(app, 'llm_completion', side_effect=[
                json.dumps({'positive': rejected}), json.dumps({'positive': accepted})
            ]) as complete:
                self.assertEqual(app.llm(self.config, idea, '', '', **options)['positive'], accepted)
                self.assertIn('Rewrite reminder', complete.call_args.args[1])
        preview = app.llm(self.config, 'Change the haircut', '', '', image_prompt=rewritten,
                          edit=True, overrides={'edit': 'Revision: {{idea}}'}, preview=True)['prompt']
        self.assertIn('Original description:\n' + rewritten, preview)
        self.assertIn('Apply only the changes', preview)

    def test_create_time_krea_preset_controls_generation_and_exact_bypasses_llm(self):
        workflow = self.config['workflows']['image']
        workflow.update(prompt_preset='wai-illustrious', instructions='Workflow-specific tags.')
        idea = 'red mug, beside the notebook'
        payload = {'mode': 'image', 'workflow': 'image', 'idea': idea, 'image_prompt_style': 'krea-2',
                   'image_prompt_rules': 'Write a natural paragraph. Preserve the exact placement.'}
        jobs = {key: {'id': key, 'state': 'running'} for key in ('optimized', 'exact')}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.object(app, 'JOBS', jobs):
            app.run_job('optimized', self.config, payload)
            self.assertEqual(jobs['optimized']['state'], 'complete')
            messages = MockService.llm_requests[-1]['messages']
            self.assertEqual(messages[1], {'role': 'user', 'content': idea})
            self.assertIn('Preserve the exact placement.', messages[0]['content'])
            self.assertIn('weight-bearing limbs', messages[0]['content'])
            self.assertNotIn('Workflow-specific tags.', messages[0]['content'])
            self.assertEqual(MockService.queued[-1]['1']['inputs']['text'], 'moonlit forest')
            count = len(MockService.llm_requests)
            app.run_job('exact', self.config, {**payload, 'positive': '  ' + idea + '\n'})
            self.assertEqual(jobs['exact']['state'], 'complete')
            self.assertEqual(len(MockService.llm_requests), count)
            self.assertEqual(MockService.queued[-1]['1']['inputs']['text'], '  ' + idea + '\n')

    def test_batch_delete_validates_all_results_before_removing_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            self.config['comfy_output_dir'] = folder
            output = root / 'test.png'
            output.write_bytes(b'fixture')
            ids = ['0123456789abcdef', '1123456789abcdef']
            asset = {'filename': output.name, 'type': 'output'}
            jobs = {job_id: {'state': 'complete', 'assets': [asset]} for job_id in ids}
            with patch.object(app, 'DATA', root), patch.object(app, 'JOBS', jobs):
                with self.assertRaisesRegex(ValueError, 'unselected result'):
                    app.delete_results(self.config, ids[:1])
                self.assertTrue(output.exists())
                app.delete_results(self.config, ids)
                self.assertFalse(output.exists())
                self.assertFalse(jobs)

    def test_edited_description_and_guides_reach_recreation_without_vision(self):
        image = self.config['workflows']['image']
        for key in ('pose', 'depth'):
            image['graph'][key] = {'class_type': 'LoadImage', 'inputs': {'image': 'default.png'}}
            image['bindings'][key] = key + '.image'
        original = b'\x89PNG\r\n\x1a\noriginal'
        depth = b'\x89PNG\r\n\x1a\ndepth'
        payload = {'mode': 'recreate', 'workflow': 'image', 'description_override': 'Two people at a table',
                   'must_keep': 'The red scarf', 'subjects': ['Left: seated', 'Right: handing over a cup'],
                   'reference_image': base64.b64encode(original).decode(), 'pose_mode': 'original',
                   'depth_mode': 'upload', 'depth_image': base64.b64encode(depth).decode()}
        job_id = '0123456789abcdef'
        jobs = {job_id: {'id': job_id, 'state': 'running', 'request': payload}}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', jobs), patch.object(app, 'describe_image') as describe, \
                patch.object(app, 'upload_image', side_effect=['pose.png', 'depth.png']) as upload:
            ref = app.generation_input(self.config, payload)
            self.assertNotIn('depth_image', payload)
            app.run_job(job_id, self.config, payload, ref)
            self.assertEqual(jobs[job_id]['state'], 'complete', jobs[job_id])
            describe.assert_not_called()
            self.assertEqual([call.args[1] for call in upload.call_args_list], [original, depth])
            for detail in ('Two people at a table', 'The red scarf', 'Left: seated', 'Right: handing over a cup'):
                self.assertIn(detail, MockService.llm_requests[-1]['prompt'])
            self.assertEqual(MockService.queued[-1]['pose']['inputs']['image'], 'pose.png')
            self.assertEqual(MockService.queued[-1]['depth']['inputs']['image'], 'depth.png')
            restored = app.replay_setup(job_id, jobs[job_id])
            self.assertEqual(restored['guides'], ['depth'])
            replay = {**restored['request'], 'replay_input': job_id}
            app.generation_input(self.config, replay)
            self.assertEqual(self.config['guide_inputs']['depth'], ('image/png', depth))

    def test_revision_submits_mask_to_its_own_image_loader(self):
        edit = profile(True)
        edit.update(kind='edit')
        edit['graph']['2']['class_type'] = 'EditSampler'
        edit['graph']['mask'] = {'class_type': 'LoadImage', 'inputs': {'image': 'default.png'}}
        edit['bindings']['mask'] = 'mask.image'
        self.config['workflows']['edit'] = edit
        job_id = '0123456789abcdef'
        payload = {'mode': 'edit', 'edit_workflow': 'edit', 'positive': 'Change the cup',
                   'source': {'job': 'original', 'asset': 0}, 'mask_mode': 'upload',
                   'mask_image': base64.b64encode(b'\x89PNG\r\n\x1a\nmask').decode()}
        jobs = {job_id: {'id': job_id, 'state': 'running', 'request': payload},
                'original': {'assets': [{'kind': 'images', 'filename': 'original.png', 'type': 'output'}]}}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', jobs), patch.object(app, 'upload_image', side_effect=['starting.png', 'painted.png']):
            ref = app.generation_input(self.config, payload)
            app.run_job(job_id, self.config, payload, ref)
            self.assertEqual(jobs[job_id]['state'], 'complete', jobs[job_id])
            self.assertEqual(MockService.queued[-1]['mask']['inputs']['image'], 'painted.png')
            self.assertEqual(MockService.queued[-1]['2']['inputs']['image'], 'starting.png')
            self.assertEqual(app.replay_setup(job_id, jobs[job_id])['guides'], ['mask'])

    def test_h3_multiline_prompt_passes_to_comfy_with_no_negative(self):
        preset = app.BUILTIN_PROMPT_PRESETS['minimax-h3']
        instructions = preset['instructions']
        positive = instructions.split('Example positive block:\n', 1)[1].split('\n\nStick to', 1)[0]
        self.config['workflows']['video'].update(prompt_preset=preset['id'], instructions=instructions)
        payload = {'mode': 'chain', 'workflow': 'image', 'video_workflow': 'video', 'positive': 'a cup',
                   'idea': 'Animate the steam', 'use_negative': True, 'video_instructions': 'Slow push.'}
        job = {'id': 'h3', 'state': 'running', 'request': payload}
        answer = {'results': [{'text': json.dumps({'positive': positive, 'negative': 'flicker'})}]}
        real_request = app.request

        def request_with_h3_response(base, path, data=None, *args, **kwargs):
            if path == '/api/v1/generate':
                self.assertIn(positive, data['prompt'])
                self.assertIn('Set negative to an empty string.', data['prompt'])
                self.assertIn('aim for 55 to 100 words across the whole block', data['prompt'])
                self.assertLess(data['prompt'].index(instructions), data['prompt'].index('Slow push.'))
                return answer
            return real_request(base, path, data, *args, **kwargs)

        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.object(app, 'JOBS', {'h3': job}), patch.object(app, 'request', side_effect=request_with_h3_response):
            app.run_job('h3', self.config, payload)
        self.assertEqual(job['state'], 'complete', job)
        self.assertEqual(MockService.queued[1]['1']['inputs'], {'text': positive, 'negative': ''})

    def test_upgrade_refreshes_only_unchanged_builtin_rules(self):
        previous_rules = ('Old rules', 'Very old rules')
        preset = {'kind': 'image', 'instructions': 'Updated rules',
                  'previous_instructions_sha256': [hashlib.sha256(rules.encode()).hexdigest() for rules in previous_rules]}
        self.config['workflows'] = {
            'unchanged': dict(profile(), prompt_preset='example', instructions='Old rules'),
            'older': dict(profile(), prompt_preset='example', instructions='Very old rules'),
            'edited': dict(profile(), prompt_preset='example', instructions='Old rules with edits'),
            'custom': dict(profile(), prompt_preset='custom', instructions='Old rules'),
        }
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.dict(app.BUILTIN_PROMPT_PRESETS, {'example': preset}):
            app.save_config(self.config)
            updated = app.read_config()['workflows']
        self.assertEqual(updated['unchanged']['instructions'], 'Updated rules')
        self.assertEqual(updated['older']['instructions'], 'Updated rules')
        self.assertEqual(updated['edited']['instructions'], 'Old rules with edits')
        self.assertEqual(updated['custom']['instructions'], 'Old rules')

    def test_chain_writes_both_prompts_with_separate_saved_instructions(self):
        self.config['workflows']['image']['instructions'] = 'Use one natural sentence.'
        self.config['workflows']['video']['instructions'] = 'Focus on camera motion.'
        payload = {'mode': 'chain', 'workflow': 'image', 'video_workflow': 'video',
                   'idea': KITE_BRIEF}
        app.generation_input(self.config, payload)
        job = {'id': 'chain', 'state': 'running', 'request': payload}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.object(app, 'JOBS', {'chain': job}):
            app.run_job('chain', self.config, payload)
        self.assertEqual(job['state'], 'complete', job)
        image, video = [req['prompt'] for req in MockService.llm_requests]
        self.assertIn('Use one natural sentence.', image)
        self.assertNotIn('Focus on camera motion.', image)
        self.assertIn('Focus on camera motion.', video)
        self.assertNotIn('Use one natural sentence.', video)
        self.assertIn(KITE_BRIEF, video)
        self.assertIn('Image prompt or description: slow camera push', video)
        self.assertEqual(job['video_prompts']['positive'], KITE_MOTION)
        self.assertEqual(MockService.queued[1]['1']['inputs']['text'], KITE_MOTION)

    def test_retry_preserves_completed_prompts_and_seed_after_render_failure(self):
        payload = {'mode': 'chain', 'workflow': 'image', 'video_workflow': 'video',
                   'idea': KITE_BRIEF, 'seed_mode': 'random'}
        failed = {'id': 'failed', 'state': 'running', 'request': payload}
        original_run_comfy = app.run_comfy

        def fail_video(config, workflow, *arguments):
            if workflow['kind'] == 'video':
                raise ValueError('Video render failed')
            return original_run_comfy(config, workflow, *arguments)

        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', {'failed': failed}):
            reference = app.generation_input(self.config, payload)
            with patch.object(app, 'run_comfy', side_effect=fail_video):
                app.run_job('failed', self.config, payload, reference)
            self.assertEqual(failed['state'], 'error', failed)
            self.assertEqual(failed['video_prompts']['positive'], KITE_MOTION)
            self.assertEqual(len(MockService.llm_requests), 2)
            config, request = app.prepare_retry(self.config, payload, failed)
            retry = {'id': 'retry', 'state': 'running', 'request': request}
            app.JOBS['retry'] = retry
            app.run_job('retry', config, request, reference)
            self.assertEqual(retry['state'], 'complete', retry)
            self.assertEqual(retry['seed'], failed['seed'])
            self.assertEqual(retry['image_prompt'], failed['image_prompt'])
            self.assertEqual(retry['video_prompts'], failed['video_prompts'])
            self.assertEqual(retry['video_llm_message'], failed['video_llm_message'])
            self.assertEqual(len(MockService.llm_requests), 2)
            self.assertEqual(len(MockService.queued), 3)

    def test_cancel_while_writing_a_prompt_stops_the_stream_before_rendering(self):
        payload = {'mode': 'image', 'workflow': 'image', 'idea': 'Blue mug', 'stream': True}
        job = {'id': 'cancelled', 'state': 'running', 'request': payload}

        def stream(*arguments):
            on_text = arguments[5]
            on_text('First chunk')
            job['cancel_requested'] = True
            on_text('Second chunk')
            self.fail('GenTool continued reading after cancellation.')

        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', {'cancelled': job}), patch.object(app, 'stream_completion', side_effect=stream):
            app.run_job('cancelled', self.config, payload)
        self.assertEqual(job['state'], 'cancelled', job)
        self.assertFalse(MockService.queued)

    def test_pipeline_video_animates_a_description_without_explicit_motion(self):
        graph = {'version': 1, 'name': 'Animate a still', 'nodes': [
            {'id': 'source', 'type': 'image_input'},
            {'id': 'scene', 'type': 'text', 'text': DESCRIPTION},
            {'id': 'video', 'type': 'video', 'video_workflow': 'video'},
        ], 'edges': [
            {'from': 'source', 'out': 'image', 'to': 'video', 'in': 'image'},
            {'from': 'scene', 'out': 'text', 'to': 'video', 'in': 'description'},
        ]}
        job_id = 'abc123def4567890'
        run = {'mode': 'pipeline', 'graph': graph}
        encoded = base64.b64encode(b'\x89PNG\r\n\x1a\nPNG fixture').decode()
        job = {'id': job_id, 'state': 'running', 'request': run}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', {job_id: job}):
            inputs = app.pipeline_inputs(self.config, {'graph': graph, 'images': {'source': encoded}})
            app.run_job(job_id, self.config, run, inputs)
        self.assertEqual(job['state'], 'complete', job)
        self.assertIn('natural continuation', MockService.llm_requests[0]['prompt'])
        self.assertIn(DESCRIPTION, MockService.llm_requests[0]['prompt'])

    def test_reject_canvas_and_link_binding(self):
        with self.assertRaisesRegex(ValueError, 'API-format'):
            app.validate_workflow({'graph': {'nodes': []}})
        p = profile()
        p['bindings']['positive'] = '2.connection'
        with self.assertRaisesRegex(ValueError, 'connection'):
            app.validate_workflow(p)

    def test_generation_rejects_invalid_workflow_mappings_before_queueing(self):
        bindings = self.config['workflows']['image']['bindings']
        payload = {'mode': 'image', 'workflow': 'image', 'positive': 'Blue mug'}
        bindings['negative'] = bindings['positive']
        with self.assertRaisesRegex(ValueError, 'different inputs'):
            app.generation_input(self.config, payload.copy())
        bindings['negative'] = '1.negative'
        bindings['seed'] = '2.image'
        with self.assertRaisesRegex(ValueError, 'seed to a number'):
            app.generation_input(self.config, payload.copy())
        bindings['seed'] = '2.seed'
        del bindings['positive']
        with self.assertRaisesRegex(ValueError, 'Map the prompt box'):
            app.generation_input(self.config, payload.copy())

    def test_save_prompt_presets_preserves_latest_workflows_and_other_presets(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)):
            app.save_config(self.config)
            preset = {'kind': 'image', 'name': 'Short scene', 'instructions': 'Keep the main subject first.', 'base': 'krea-2'}
            first = app.save_prompt_preset(preset)
            latest = app.read_config()
            latest['workflows']['image']['name'] = 'Updated image workflow'
            app.save_config(latest)
            second = app.save_prompt_preset({**preset, 'name': 'Detailed scene', 'instructions': 'Include lighting and framing.'})
            with self.assertRaisesRegex(ValueError, 'already exists'):
                app.save_prompt_preset({**preset, 'name': '  SHORT SCENE  '})
            self.assertEqual([item['id'] for item in second['custom_prompt_presets'][-2:]], [first['id'], second['id']])
            self.assertEqual(app.read_config()['workflows']['image']['name'], 'Updated image workflow')

    def test_comfy_execution_error(self):
        with patch.object(app, 'request', side_effect=[{'prompt_id': 'bad'}, {'bad': {'status': {'status_str': 'error', 'messages': ['out of memory']}}}]):
            with self.assertRaisesRegex(ValueError, 'out of memory'):
                app.run_comfy(self.config, profile(), {'positive': 'test'}, lambda *a, **k: None)

    def test_generation_seed_modes_with_unmapped_comfy_seed(self):
        self.config['workflows']['image']['bindings'].pop('seed')
        cases = [('workflow', None, 1), ('random', None, 532), ('fixed', '18446744073709551615', 2**64 - 1)]
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', {}), patch.object(app.secrets, 'randbelow', return_value=532):
            for seed_mode, seed, expected in cases:
                with self.subTest(seed_mode=seed_mode):
                    payload = {'mode': 'image', 'workflow': 'image', 'positive': 'blue cup', 'seed_mode': seed_mode}
                    if seed is not None:
                        payload['seed'] = seed
                    app.JOBS['seed'] = {'id': 'seed', 'state': 'running', 'request': payload}
                    app.run_job('seed', self.config, payload, app.generation_input(self.config, payload))
                    self.assertEqual(app.JOBS['seed']['state'], 'complete')
                    self.assertEqual(MockService.queued[-1]['2']['inputs']['seed'], expected)
                    self.assertEqual(app.JOBS['seed']['render_seeds']['workflow'], [seed if seed else expected])

    def test_open_workflows_folder_keeps_user_edits(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            workflows = {'image': profile()}
            app.export_workflow_copies(path, workflows)
            exported, = path.glob('*.json')
            self.assertEqual(json.loads(exported.read_text('utf-8')), workflows['image']['graph'])
            exported.write_text('edited copy', 'utf-8')
            app.export_workflow_copies(path, workflows)
            self.assertEqual(exported.read_text('utf-8'), 'edited copy')
            workflows['image']['graph']['2']['inputs']['seed'] = 10
            app.export_workflow_copies(path, workflows)
            self.assertEqual(len(list(path.glob('*.json'))), 2)

    def test_cancel_only_interrupts_its_own_comfy_prompt(self):
        for running in (True, False):
            with self.subTest(running=running):
                queue = {'queue_running': [[0, 'mine' if running else 'other']]}
                responses = [{'prompt_id': 'mine'}, (b'', ''), queue]
                if running:
                    responses.extend([(b'', ''), {'queue_running': [[1, 'other']]}])
                with patch.object(app, 'request', side_effect=responses) as request, patch.object(app.time, 'sleep'):
                    with self.assertRaises(app.GenerationCancelled):
                        app.run_comfy(self.config, profile(), {'positive': 'test'}, lambda *a, **k: None,
                                      cancel_requested=lambda: True)
                self.assertEqual([call.args[1] for call in request.call_args_list],
                                 ['/prompt', '/queue', '/queue'] + (['/interrupt', '/queue'] if running else []))
                self.assertEqual(request.call_args_list[1].args[2], {'delete': ['mine']})
                if running:
                    self.assertEqual(request.call_args_list[3].args[2], {'prompt_id': 'mine'})

    def test_still_image_preview_survives_comfyui_disconnect(self):
        asset = {'kind': 'images', 'filename': 'saved.png', 'type': 'output'}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)):
            app.cache_result_images(self.config, [asset])
            with patch.object(app, 'request', side_effect=OSError('ComfyUI offline')) as fetch:
                self.assertEqual(app.read_frame(self.config, asset), (b'PNG fixture', '.png'))
                fetch.assert_not_called()
                with self.assertRaisesRegex(OSError, 'offline'):
                    app.read_frame(self.config, {**asset, 'filename': 'not-cached.png'})

    def test_malformed_llm_response(self):
        with patch.object(app, 'request', return_value={'results': [{'text': 'just some prose'}]}):
            with self.assertRaisesRegex(ValueError, 'valid prompt JSON'):
                app.llm(self.config, 'test', 'Anime', '')

    def test_http_session_protection_and_settings(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), app.Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f'http://127.0.0.1:{server.server_port}'
        try:
            with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)):
                state = app.request(url, '/api/state')
                self.assertIn('token', state)
                presets = app.request(url, '/prompt-presets.json')
                self.assertEqual({preset['id']: preset['kind'] for preset in presets},
                                 {'krea-2': 'image', 'krea-2-raw-cfg': 'image', 'wai-illustrious': 'image',
                      'minimax-h3': 'video', 'wan-2-2': 'video', 'ltx-image-to-video': 'video'})
                with self.assertRaisesRegex(ValueError, '403'):
                    app.request(url, '/api/config', self.config)
                app.request(url, '/api/config', self.config, headers={'X-GenTool-Token': state['token']})
                self.assertEqual(app.read_config()['comfy_url'], self.url)
                drafted = app.request(url, '/api/prompts', {'workflow': 'image', 'idea': 'moonlit forest',
                                                           'use_negative': False, 'image_instructions': 'Use a fixed frame.'},
                                      headers={'X-GenTool-Token': state['token']})
                self.assertEqual(drafted['negative'], '')
                self.assertIn('cinematic', MockService.llm_requests[-1]['prompt'])
                self.assertIn('Use a fixed frame.', MockService.llm_requests[-1]['prompt'])
                with self.assertRaisesRegex(ValueError, '403'):
                    app.request(url, '/api/state', headers={'Host': 'attacker.example'})
        finally:
            server.shutdown()
            server.server_close()

    def test_describe_and_recreate_from_an_upload(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), app.Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f'http://127.0.0.1:{server.server_port}'
        encoded = base64.b64encode(b'\x89PNG\r\n\x1a\nPNG fixture').decode()
        uploaded = {'reference_image': encoded}
        self.config['workflows']['other'] = profile()
        self.config['workflows']['other']['graph']['2']['inputs']['fixture'] = 'selected workflow'
        self.config['workflows']['other']['instructions'] = 'Use natural language.'
        try:
            with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), patch.object(app, 'JOBS', {}):
                app.save_config(self.config)
                headers = {'X-GenTool-Token': app.request(url, '/api/state')['token']}
                with self.assertRaisesRegex(ValueError, 'Choose a PNG'):
                    app.request(url, '/api/describe', {'reference_image': 'YXNk'}, headers=headers)
                result = app.request(url, '/api/describe', uploaded, headers=headers)
                self.assertEqual(result, {'description': DESCRIPTION})
                self.assertEqual(MockService.queued, [])
                job = app.request(url, '/api/generate', {**uploaded, 'mode': 'recreate', 'workflow': 'other',
                                                        'realistic_description': True, 'stream': True}, headers=headers)
                deadline = time.monotonic() + 4
                path = Path(folder) / f"job-{job['id']}.json"
                while not path.exists() and time.monotonic() < deadline:
                    time.sleep(0.01)
                server_job = json.loads(path.read_text('utf-8'))
                self.assertEqual(server_job['state'], 'complete', server_job)
                self.assertEqual(server_job['description'], DESCRIPTION)
                self.assertEqual(server_job['image_prompt'], 'slow camera push')
                self.assertNotIn('reference_image', server_job['request'])
                self.assertNotIn('live_text', server_job)
                self.assertEqual(len(MockService.llm_requests), 3)
                self.assertTrue(all(item['images'] == [encoded] for item in MockService.llm_requests[:2]))
                self.assertNotIn('images', MockService.llm_requests[2])
                self.assertIn('Leave out the art style', MockService.llm_requests[0]['prompt'])
                for item in MockService.llm_requests[:2]:
                    self.assertIn('specific visible body parts involved in contact', item['prompt'])
                    self.assertIn('say what is obscured', item['prompt'])
                    self.assertIn('adulthood is unclear', item['prompt'])
                self.assertNotIn('cat-ear headband', MockService.llm_requests[0]['prompt'])
                self.assertIn('cat-ear headband', MockService.llm_requests[1]['prompt'])
                self.assertIn(DESCRIPTION, MockService.llm_requests[2]['prompt'])
                self.assertIn('Use natural language.', MockService.llm_requests[2]['prompt'])
                original, mime = app.request(url, '/api/original/' + job['id'], raw=True)
                self.assertEqual(original, base64.b64decode(encoded))
                self.assertEqual(mime, 'image/png')
                graph, = MockService.queued
                self.assertEqual(graph['1']['inputs'], {'text': 'slow camera push', 'negative': 'flicker'})
                self.assertEqual(graph['2']['inputs']['fixture'], 'selected workflow')
                self.assertFalse(MockService.uploaded)
        finally:
            server.shutdown()
            server.server_close()

    def test_streaming_description_for_both_providers(self):
        image = ('image/png', b'PNG fixture')
        for provider, response in [('kobold', DESCRIPTION), ('openai', 'A moonlit forest.')]:
            with self.subTest(provider=provider):
                self.config.update(provider=provider, llm_url=self.url + ('/v1' if provider == 'openai' else ''))
                chunks = []
                self.assertEqual(app.describe_image(self.config, image, on_text=chunks.append), response)
                self.assertEqual(''.join(chunks), response)

    def test_photo_questions_and_description_share_the_selected_vision_route(self):
        self.config['model_profiles'] = {'vision': {
            'name': 'Vision', 'provider': 'kobold_router', 'llm_url': self.url, 'model': 'vision-b.kcpps', 'vision': True,
        }}
        self.config['workflows']['image']['vision_model'] = 'vision'
        png = b'\x89PNG\r\n\x1a\nPNG fixture'
        encoded = base64.b64encode(png).decode()
        job_id = 'f' * 16
        jobs = {job_id: {'assets': [{'kind': 'images', 'filename': 'generated.png'}], 'original_suffix': '.png'}}
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)), \
                patch.object(app, 'JOBS', jobs), patch.object(app, 'read_frame', return_value=(png, '.png')):
            app.save_config(self.config)
            original = app.original_path(job_id, '.png')
            original.parent.mkdir()
            original.write_bytes(png)
            with ThreadingHTTPServer(('127.0.0.1', 0), app.Handler) as server:
                threading.Thread(target=server.serve_forever, daemon=True).start()
                try:
                    url = f'http://127.0.0.1:{server.server_port}'
                    headers = {'X-GenTool-Token': app.TOKEN}
                    settings = {'workflow': 'image', 'realistic_description': True,
                                'description_notes': 'Focus on the left hand.'}
                    preview = app.request(url, '/api/prompt-preview', {'kind': 'describe', **settings}, headers=headers)
                    description = app.request(url, '/api/describe', {**settings, 'reference_image': encoded,
                                              'include_inputs': True}, headers=headers)
                    for source in ({'reference_image': encoded}, {'source': {'job': job_id, 'asset': 0}}, {'replay_input': job_id}):
                        reply = app.request(url, '/api/photo-question', {**settings, **source, 'question': 'What is near the mug?'}, headers=headers)
                        self.assertEqual(reply['answer'], 'An open notebook on a warmly lit table.')
                    described, *questions = MockService.llm_requests
                    self.assertEqual(described['messages'][0]['content'][0]['text'], preview['prompt'])
                    self.assertIn('Focus on the left hand.', preview['prompt'])
                    self.assertTrue(preview['prompt'].rstrip().endswith('Description:'))
                    inspected, = description['requests']
                    self.assertEqual(inspected['payload']['messages'][0]['content'][0]['text'], preview['prompt'])
                    self.assertEqual(inspected['payload']['messages'][0]['content'][1]['image_url']['url'], '[attached image]')
                    self.assertEqual(inspected['attachment'], {'mime': 'image/png', 'bytes': len(png)})
                    for sent in questions:
                        self.assertEqual(sent['model'], described['model'])
                        self.assertEqual(sent['messages'][0]['content'][1], described['messages'][0]['content'][1])
                        self.assertIn('What is near the mug?', sent['messages'][0]['content'][0]['text'])
                    app.request(url, '/api/photo-question', {'reference_image': encoded, 'question': 'What color is the mug?'}, headers=headers)
                    entry = MockService.llm_requests[-1]['messages'][0]['content']
                    self.assertEqual(entry[1]['image_url']['url'], 'data:image/png;base64,' + encoded)
                    self.assertFalse(MockService.queued)
                finally:
                    server.shutdown()

    def test_kobold_photo_question_streams_chat_and_keeps_legacy_endpoint_support(self):
        png = b'\x89PNG\r\n\x1a\nPNG fixture'
        payload = {'reference_image': base64.b64encode(png).decode(), 'question': 'What color is the mug?'}
        for chat_available, route in ((True, '/v1/chat/completions'), (False, '/api/extra/generate/stream')):
            with self.subTest(route=route), patch.object(MockService, 'chat_available', chat_available):
                config, requests = app.capture_llm_inputs(self.config, 'Ask about photo')
                chunks = []
                self.assertEqual(app.ask_about_photo(config, payload, chunks.append), {'answer': 'The mug is green.'})
                self.assertEqual(''.join(chunks), 'The mug is green.')
                self.assertEqual(requests[-1]['route'], route)
                self.assertEqual(requests[-1]['attachment'], {'mime': 'image/png', 'bytes': len(png)})

    def test_photo_description_check_uses_both_views_and_redacts_artifact_data(self):
        photo = b'\x89PNG\r\n\x1a\nPNG fixture'
        crop = b'\xff\xd8\xffJPEG fixture'
        payload = {'reference_image': base64.b64encode(photo).decode(),
                   'close_up': base64.b64encode(crop).decode(),
                   'description': 'One person is balancing alone.'}
        chunks = []
        checked = app.check_photo_description(self.config, payload, chunks.append)
        self.assertEqual(checked['description'], 'The person on the mat supports the other person at the shoulders.')
        self.assertEqual(''.join(chunks), checked['description'])
        sent = MockService.llm_requests[-1]['messages'][0]['content']
        self.assertEqual(sent[1]['image_url']['url'], 'data:image/png;base64,' + payload['reference_image'])
        self.assertEqual(sent[3]['image_url']['url'], 'data:image/jpeg;base64,' + payload['close_up'])
        self.assertIn(payload['description'], sent[-1]['text'])
        trace, = checked['requests']
        self.assertEqual(trace['close_up'], {'mime': 'image/jpeg', 'bytes': len(crop)})
        self.assertNotIn(payload['close_up'], json.dumps(trace))
        self.assertIn('[attached image]', json.dumps(trace))

    def test_photo_detail_refines_only_the_targeted_part_of_the_description(self):
        original = 'On the left, a person with long hair wears a green jacket. Another person holds a red mug.'
        question = 'How is the hair styled?'
        detail = 'The person has a short blunt bob.'
        updated = app.refine_photo_description(self.config, {'description': original, 'question': question, 'detail': detail})
        self.assertEqual(updated['description'], original.replace('long hair', 'a short blunt bob'))
        self.assertEqual(updated['requests'][0]['payload']['prompt'], MockService.llm_requests[-1]['prompt'])
        self.assertIn(detail, updated['requests'][0]['payload']['prompt'])
        self.assertNotIn('attachment', updated['requests'][0])
        with patch.object(app, 'llm_completion', return_value='{"changes":[{"find":"person","replacement":"driver"}]}'):
            with self.assertRaisesRegex(ValueError, 'could not locate'):
                app.refine_photo_description(self.config, {'description': original, 'question': question, 'detail': detail})
        self.assertEqual(app.refine_photo_description(self.config, {'question': question, 'detail': detail}),
                         {'description': detail, 'requests': []})

    def test_reference_recreation_can_restore_release_and_delete_result(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), app.Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f'http://127.0.0.1:{server.server_port}'
        original = b'\x89PNG\r\n\x1a\nPNG fixture'
        edit = profile(True)
        edit['kind'] = 'edit'
        edit['graph']['2']['class_type'] = 'EditSampler'
        edit['instructions'] = 'Keep the composition.'
        self.config['workflows']['edit'] = edit
        try:
            with tempfile.TemporaryDirectory() as directory, patch.object(app, 'DATA', Path(directory)), patch.object(app, 'JOBS', {}):
                folder = Path(directory)
                output = folder / 'comfy-output'
                output.mkdir()
                self.config['comfy_output_dir'] = str(output)
                app.save_config(self.config)
                headers = {'X-GenTool-Token': app.request(url, '/api/state')['token']}
                def post(route, data):
                    return app.request(url, '/api/' + route, data, headers=headers)

                def wait_for(job_id):
                    path = folder / f'job-{job_id}.json'
                    deadline = time.monotonic() + 4
                    while not path.exists() and time.monotonic() < deadline:
                        time.sleep(0.01)
                    saved = json.loads(path.read_text('utf-8'))
                    self.assertEqual(saved['state'], 'complete', saved)
                    return saved

                payload = {'mode': 'recreate', 'recreate_method': 'reference', 'edit_workflow': 'edit',
                           'reference_image': base64.b64encode(original).decode(), 'seed': 123}
                job_id = post('generate', payload)['id']
                saved = wait_for(job_id)
                self.assertEqual(saved['description'], DESCRIPTION)
                self.assertTrue(MockService.uploaded)
                self.assertEqual(MockService.queued[0]['2']['inputs']['image'], 'studio/uploaded.png')
                self.assertIn('Keep the composition.', MockService.llm_requests[1]['prompt'])
                expanded = post('prompt-preview', {'kind': 'describe'})['prompt']
                self.assertEqual(saved['description_prompt'], expanded)
                graph = post('result-workflow', {'job': job_id, 'stage': 'edit_workflow'})['graph']
                self.assertEqual(graph, MockService.queued[0])

                trace = post('result-inputs', {'job': job_id})
                vision, prompt, upload, render = trace['requests']
                self.assertEqual([entry['kind'] for entry in trace['requests']], ['llm', 'llm', 'upload', 'comfy'])
                self.assertEqual(vision['payload']['prompt'], expanded)
                self.assertEqual(vision['payload']['images'], ['[attached image]'])
                self.assertEqual(prompt['payload']['prompt'], MockService.llm_requests[1]['prompt'])
                self.assertEqual(render['mapped']['image'], 'studio/uploaded.png')
                self.assertEqual(json.loads(render['json'])['prompt'], graph)
                attachment = vision['attachment']['file']
                self.assertEqual(upload['attachment']['file'], attachment)
                self.assertEqual(app.request(url, f'/api/input-image/{job_id}/{attachment}', raw=True), (original, 'image/png'))

                restored = post('result-setup', {'job': job_id})
                self.assertTrue(restored['saved_input'])
                self.assertEqual(restored['request']['seed'], 123)
                del self.config['workflows']['edit']
                app.save_config(self.config)
                rerun_id = post('generate', {**restored['request'], 'replay_input': job_id})['id']
                wait_for(rerun_id)
                self.assertEqual(MockService.queued[0], MockService.queued[1])
                (output / 'image.png').write_bytes(b'result')
                (output / 'keep.png').write_bytes(b'unrelated')
                with self.assertRaisesRegex(ValueError, 'Confirm permanent deletion'):
                    post('delete-result', {'job': job_id})
                with self.assertRaisesRegex(ValueError, 'shared file'):
                    post('delete-result', {'job': job_id, 'confirmed': True})
                # Simulate a workflow using a unique output filename for the second run.
                app.JOBS[rerun_id]['assets'][0]['filename'] = 'other.png'
                self.assertTrue(post('delete-result', {'job': job_id, 'confirmed': True})['ok'])
                self.assertFalse((output / 'image.png').exists())
                self.assertFalse((folder / 'originals' / (job_id + '.png')).exists())
                self.assertFalse((folder / ('job-' + job_id + '.json')).exists())
                self.assertFalse((folder / 'input-images' / job_id).exists())
                self.assertFalse(any((folder / 'images').glob('image-*.png')))
                self.assertTrue((output / 'keep.png').exists())
                with self.assertRaisesRegex(ValueError, 'Result media unavailable'):
                    app.request(url, f'/api/media?job={job_id}&asset=0', raw=True)
        finally:
            server.shutdown()
            server.server_close()

    def test_delete_rejects_paths_outside_comfy_folder(self):
        with tempfile.TemporaryDirectory() as directory:
            for source in ({'filename': '../keep.png', 'subfolder': '', 'type': 'output'},
                           {'filename': 'keep.png', 'subfolder': '../other', 'type': 'output'},
                           {'filename': 'keep.png', 'subfolder': '.. /other', 'type': 'output'}):
                with self.assertRaisesRegex(ValueError, 'invalid ComfyUI file path'):
                    app.safe_output_path(directory, source)

    def test_template_preview_and_saved_default(self):
        self.config['workflows']['image']['instructions'] = 'Use natural language.'
        default = app.LLM_TEMPLATES['image']
        custom = 'Custom instruction. ' + default
        preview = app.workflow_prompt(self.config, {'idea': 'coast {{model_rules}}', 'llm_templates': {'image': custom}},
                                      self.config['workflows']['image'], preview=True)
        self.assertIn('Custom instruction.', preview['prompt'])
        self.assertIn('coast {{model_rules}}', preview['prompt'])
        self.assertIn('Use natural language.', preview['prompt'])
        self.assertNotIn('Custom instruction.', app.workflow_prompt(
            self.config, {'idea': 'coast'}, self.config['workflows']['image'], preview=True)['prompt'])
        with tempfile.TemporaryDirectory() as folder, patch.object(app, 'DATA', Path(folder)):
            self.config['llm_templates']['image'] = custom
            app.save_config(self.config)
            saved = app.read_config()
            app.workflow_prompt(saved, {'idea': 'coast'}, saved['workflows']['image'])
            self.assertTrue(MockService.llm_requests[-1]['prompt'].startswith('Custom instruction.'))


if __name__ == '__main__':
    unittest.main()
