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
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app


DESCRIPTION = 'A green ceramic mug sits to the left of an open notebook. Warm light falls across the table.'


class MockService(BaseHTTPRequestHandler):
    queued = []
    llm_requests = []
    uploaded = False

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
                if self.path.endswith('/stream'):
                    events = [f"data: {json.dumps({'token': chunk})}\n\n" for chunk in (answer[:20], answer[20:])]
                    return self.reply(''.join(events).encode(), 'text/event-stream')
                result = {'results': [{'text': answer}]}
            elif self.path == '/v1/chat/completions':
                type(self).llm_requests.append(data)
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
                    event = {'choices': [{'delta': {'content': 'A moonlit forest.'}}]}
                    return self.reply(f'data: {json.dumps(event)}\n\ndata: [DONE]\n\n'.encode(), 'text/event-stream')
                result = {'choices': [{'message': {'content': '{"positive":"moonlit forest","negative":""}'}}]}
            else:
                self.send_error(404)
                return
        self.reply(json.dumps(result).encode())

    def do_GET(self):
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
        edit.update(kind='edit', instructions='Use edit commands.')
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
            prompt = MockService.llm_requests[-1]['prompt']
            for expected in ('Use edit commands.', 'Make the coat blue', 'a red coat'):
                self.assertIn(expected, prompt)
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
                   'idea': 'A red kite on a beach'}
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
        self.assertIn('slow camera push', video)

    def test_reject_canvas_and_link_binding(self):
        with self.assertRaisesRegex(ValueError, 'API-format'):
            app.validate_workflow({'graph': {'nodes': []}})
        p = profile()
        p['bindings']['positive'] = '2.connection'
        with self.assertRaisesRegex(ValueError, 'connection'):
            app.validate_workflow(p)

    def test_comfy_execution_error(self):
        with patch.object(app, 'request', side_effect=[{'prompt_id': 'bad'}, {'bad': {'status': {'status_str': 'error', 'messages': ['out of memory']}}}]):
            with self.assertRaisesRegex(ValueError, 'out of memory'):
                app.run_comfy(self.config, profile(), {'positive': 'test'}, lambda *a, **k: None)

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
                                  'minimax-h3': 'video', 'wan-2-2': 'video'})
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
