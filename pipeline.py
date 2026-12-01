"""Graph schema and execution ordering shared by the beta editor and runner."""

import re


PIPELINE_TYPES = {
    'text': {'label': 'Text input', 'inputs': {}, 'outputs': {'text': 'text'}},
    'image_input': {'label': 'Image input', 'inputs': {}, 'outputs': {'image': 'image', 'notes': 'text'}},
    'describe': {'label': 'Describe image', 'inputs': {'image': 'image'}, 'outputs': {'text': 'text'}},
    'combine': {'label': 'Combine descriptions', 'inputs': {'text_a': 'text', 'text_b': 'text', 'notes': 'text'},
                'outputs': {'text': 'text'}},
    'image': {'label': 'Text to image', 'inputs': {'text': 'text'},
              'outputs': {'image': 'image', 'prompt': 'text'}},
    'chain': {'label': 'Text to image to video', 'inputs': {'text': 'text'},
              'outputs': {'image': 'image', 'video': 'video', 'prompt': 'text', 'motion': 'text'}},
    'video': {'label': 'Image to video', 'inputs': {'image': 'image', 'description': 'text', 'text': 'text'},
              'outputs': {'video': 'video', 'motion': 'text'}},
    'edit': {'label': 'Image to image', 'inputs': {'image': 'image', 'text': 'text'},
             'outputs': {'image': 'image', 'prompt': 'text'}},
    'recreate': {'label': 'Describe & Recreate', 'inputs': {'image': 'image'},
                 'outputs': {'image': 'image', 'text': 'text', 'prompt': 'text'}},
    'output': {'label': 'Output', 'inputs': {'value': 'any'}, 'outputs': {}},
}

STARTER_PIPELINE_ID = '0000000000000001'
STARTER_PIPELINE = {
    'version': 1,
    'name': 'Two vision models → Image to Image',
    'nodes': [
        {'id': 'source', 'type': 'image_input', 'label': 'Original image', 'x': 32, 'y': 192},
        {'id': 'first', 'type': 'describe', 'label': 'Describe image A', 'x': 278, 'y': 36},
        {'id': 'second', 'type': 'describe', 'label': 'Describe image B', 'x': 278, 'y': 318},
        {'id': 'merge', 'type': 'combine', 'label': 'Combine descriptions', 'x': 524, 'y': 76,
         'rules': 'Write one image-to-image prompt. Preserve the subjects, layout, and visible details. '
                  'Carry through any must-keep details and omit uncertain guesses.'},
        {'id': 'recreate', 'type': 'edit', 'label': 'Image to Image', 'x': 770, 'y': 192, 'manual': True},
        {'id': 'final', 'type': 'output', 'label': 'Recreated image', 'x': 1016, 'y': 192},
    ],
    'edges': [
        {'from': 'source', 'out': 'image', 'to': 'first', 'in': 'image'},
        {'from': 'source', 'out': 'image', 'to': 'second', 'in': 'image'},
        {'from': 'first', 'out': 'text', 'to': 'merge', 'in': 'text_a'},
        {'from': 'second', 'out': 'text', 'to': 'merge', 'in': 'text_b'},
        {'from': 'source', 'out': 'notes', 'to': 'merge', 'in': 'notes'},
        {'from': 'source', 'out': 'image', 'to': 'recreate', 'in': 'image'},
        {'from': 'merge', 'out': 'text', 'to': 'recreate', 'in': 'text'},
        {'from': 'recreate', 'out': 'image', 'to': 'final', 'in': 'value'},
    ],
}

FIELD_LIMITS = {'text': 20000, 'negative': 20000, 'image_instructions': 20000, 'video_instructions': 20000,
                'workflow': 100, 'video_workflow': 100, 'edit_workflow': 100,
                'rules': 12000, 'notes': 4000, 'model_profile': 64, 'text_model': 64, 'vision_model': 64}


def validate_pipeline(graph):
    if not isinstance(graph, dict) or type(graph.get('version')) is not int or graph['version'] != 1:
        raise ValueError('Choose a GenTool pipeline JSON file (version 1).')
    name, nodes, edges = graph.get('name'), graph.get('nodes'), graph.get('edges')
    if not isinstance(name, str) or not name.strip() or len(name) > 100:
        raise ValueError('Give the pipeline a name (up to 100 characters).')
    if not isinstance(nodes, list) or len(nodes) > 40 or not isinstance(edges, list) or len(edges) > 100:
        raise ValueError('A pipeline can contain up to 40 nodes and 100 connections.')
    clean_nodes = {}
    for node in nodes:
        if not isinstance(node, dict):
            raise ValueError('Invalid pipeline node.')
        key, kind, label = node.get('id'), node.get('type'), node.get('label', '')
        if (not isinstance(key, str) or not re.fullmatch(r'[a-z0-9]{1,32}', key) or key in clean_nodes
                or not isinstance(kind, str) or kind not in PIPELINE_TYPES or not isinstance(label, str)
                or len(label) > 100):
            raise ValueError('A node has an invalid ID, type, or label.')
        x, y = node.get('x', 0), node.get('y', 0)
        if any(type(n) not in (int, float) or not 0 <= n <= 20000 for n in (x, y)):
            raise ValueError('A node is outside the canvas.')
        clean = {'id': key, 'type': kind, 'label': label, 'x': x, 'y': y}
        for field, limit in FIELD_LIMITS.items():
            value = node.get(field, '')
            if not isinstance(value, str) or len(value) > limit:
                raise ValueError(f'Invalid {field.replace("_", " ")} on {label or PIPELINE_TYPES[kind]["label"]}.')
            if value:
                clean[field] = value
        for field, default in (('manual', False), ('realistic_description', False), ('use_negative', True)):
            value = node.get(field, default)
            if type(value) is not bool:
                raise ValueError('Invalid node option.')
            if value != default:
                clean[field] = value
        seed = node.get('seed')
        if seed is not None:
            if type(seed) is not int or not 0 <= seed < 2**32:
                raise ValueError('A node seed must be an integer from 0 to 4294967295.')
            clean['seed'] = seed
        method = node.get('recreate_method', 'text')
        if method not in ('text', 'reference'):
            raise ValueError('Invalid recreation method.')
        if method != 'text':
            clean['recreate_method'] = method
        clean_nodes[key] = clean
    incoming = {key: {} for key in clean_nodes}
    dependents = {key: [] for key in clean_nodes}
    clean_edges = []
    for edge in edges:
        if not isinstance(edge, dict):
            raise ValueError('Invalid pipeline connection.')
        source, target, out, port = (edge.get(field) for field in ('from', 'to', 'out', 'in'))
        if (not all(isinstance(value, str) for value in (source, target, out, port))
                or source not in clean_nodes or target not in clean_nodes or source == target):
            raise ValueError('A connection uses a missing node or connects a node to itself.')
        source_type = PIPELINE_TYPES[clean_nodes[source]['type']]['outputs'].get(out)
        target_type = PIPELINE_TYPES[clean_nodes[target]['type']]['inputs'].get(port)
        if source_type is None or target_type not in (source_type, 'any'):
            raise ValueError('Connect ports of the same type, or connect an output to an Output node.')
        if port in incoming[target]:
            raise ValueError('An input can have only one connection.')
        incoming[target][port] = (source, out)
        dependents[source].append(target)
        clean_edges.append({'from': source, 'out': out, 'to': target, 'in': port})
    counts = {key: len(ports) for key, ports in incoming.items()}
    ready = [key for key, count in counts.items() if count == 0]
    order = []
    while ready:
        key = ready.pop(0)
        order.append(key)
        for target in dependents[key]:
            counts[target] -= 1
            if counts[target] == 0:
                ready.append(target)
    if len(order) != len(clean_nodes):
        raise ValueError('Connections form a loop. Remove a connection before running.')
    return {'version': 1, 'name': name.strip(), 'nodes': list(clean_nodes.values()), 'edges': clean_edges}, order, incoming
