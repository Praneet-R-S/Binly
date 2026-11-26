import numpy as np
from PIL import Image

class WasteClassifier:
    def __init__(self):
        self.categories = [
            {
                'category': 'wet_waste',
                'subcategory': 'Vegetable scraps',
                'disposal_instructions': [
                    'Place in WET WASTE bin',
                    'Can be composted at home',
                    'Keep separate from dry waste'
                ],
                'composting_tip': 'Excellent for home composting! Chop into small pieces for faster decomposition.',
                'hazard_warning': None
            },
            {
                'category': 'dry_waste',
                'subcategory': 'Paper waste',
                'disposal_instructions': [
                    'Place in DRY WASTE bin',
                    'Can be recycled',
                    'Remove any plastic coating if present'
                ],
                'composting_tip': None,
                'hazard_warning': None
            },
            {
                'category': 'recyclable_plastic',
                'subcategory': 'PET bottle',
                'disposal_instructions': [
                    'Clean and dry the plastic item',
                    'Remove any labels if possible',
                    'Place in the DRY/RECYCLABLE bin',
                    'This will be collected by your waste picker'
                ],
                'composting_tip': None,
                'hazard_warning': None
            },
            {
                'category': 'recyclable_metal',
                'subcategory': 'Aluminum can',
                'disposal_instructions': [
                    'Rinse the container',
                    'Crush if possible to save space',
                    'Place in RECYCLABLE bin',
                    'High value recyclable material'
                ],
                'composting_tip': None,
                'hazard_warning': None
            },
            {
                'category': 'ewaste',
                'subcategory': 'Electronic device',
                'disposal_instructions': [
                    'DO NOT place in regular bins',
                    'Store separately for E-waste collection',
                    'Contact collector for special pickup',
                    'Contains valuable recyclable materials'
                ],
                'composting_tip': None,
                'hazard_warning': 'Contains hazardous materials. Requires special handling.'
            },
            {
                'category': 'hazardous',
                'subcategory': 'Battery',
                'disposal_instructions': [
                    'HAZARDOUS WASTE - Special handling required',
                    'Store in separate sealed container',
                    'Contact municipal authorities for disposal',
                    'Never throw in regular waste'
                ],
                'composting_tip': None,
                'hazard_warning': '⚠️ HAZARDOUS: Contains toxic materials that can contaminate soil and water'
            }
        ]
        
        self._load_model()

    # Keywords matched against ImageNet label names -> waste category
    KEYWORDS = {
        'wet_waste': ['banana', 'granny smith', 'orange', 'lemon', 'fig', 'pineapple', 'strawberry', 'pomegranate',
                      'jackfruit', 'custard apple', 'broccoli', 'cauliflower', 'cabbage', 'zucchini', 'squash',
                      'cucumber', 'artichoke', 'bell pepper', 'mushroom', 'corn', 'acorn', 'hay',
                      'pizza', 'burrito', 'hotdog', 'hot dog', 'cheeseburger', 'bagel', 'pretzel', 'meat loaf',
                      'potpie', 'guacamole', 'carbonara', 'trifle', 'ice cream', 'dough', 'consomme',
                      'mashed potato', 'french loaf', 'daisy', 'buckeye', 'rapeseed', 'agaric', 'bolete'],
        'dry_waste': ['envelope', 'carton', 'paper towel', 'toilet tissue', 'packet', 'book jacket', 'comic book',
                      'menu', 'crossword', 'binder', 'diaper', 'band aid', 'mask', 'sock', 'jersey',
                      'sweatshirt', 'running shoe', 'sandal', 'paper', 'tray', 'handkerchief', 'wool',
                      'doormat', 'rubber eraser', 'matchstick', 'cup'],
        'recyclable_plastic': ['water bottle', 'pop bottle', 'water jug', 'plastic bag', 'pill bottle',
                               'lotion', 'sunscreen', 'soap dispenser', 'bucket', 'bottlecap',
                               'measuring cup', 'mixing bowl', 'beaker', 'wine bottle', 'beer bottle',
                               'whiskey jug', 'goblet', 'vase', 'packet'],
        'recyclable_metal': ['beer can', 'tin can', 'can opener', 'caldron', 'frying pan', 'wok', 'dutch oven',
                             'chain', 'nail', 'screw', 'padlock', 'spatula', 'ladle', 'strainer', 'coffeepot',
                             'teapot', 'safety pin', 'hammer', 'screwdriver', 'mailbox', 'milk can'],
        'ewaste': ['cellular telephone', 'dial telephone', 'laptop', 'notebook', 'desktop computer',
                   'computer keyboard', 'mouse', 'monitor', 'screen', 'television', 'remote control', 'ipod',
                   'modem', 'hard disc', 'printer', 'projector', 'radio', 'tape player', 'cassette', 'joystick',
                   'calculator', 'digital clock', 'digital watch', 'hand-held computer', 'loudspeaker',
                   'microphone', 'iron', 'hair dryer', 'toaster', 'microwave', 'electric fan', 'switch', 'cd player'],
        'hazardous': ['syringe', 'battery', 'lighter', 'spray', 'flashlight', 'torch', 'lipstick',
                      'nail polish', 'medicine chest', 'pill', 'oil filter', 'paintbrush', 'candle'],
    }
    MIN_CONFIDENCE = 0.15  # below this total probability we report "unknown"

    def _load_model(self):
        import torch
        from torchvision.models import mobilenet_v3_large, MobileNet_V3_Large_Weights
        self.torch = torch
        weights = MobileNet_V3_Large_Weights.IMAGENET1K_V2
        self.model = mobilenet_v3_large(weights=weights).eval()
        self.transform = weights.transforms()
        self.labels = [l.lower() for l in weights.meta['categories']]
        self.label_category = {}
        for idx, label in enumerate(self.labels):
            for cat, words in self.KEYWORDS.items():
                if any(w in label for w in words):
                    self.label_category[idx] = cat
                    break
        print(f"✓ Waste Classifier loaded (MobileNetV3, {len(self.label_category)} labels mapped)")

    def preprocess_image(self, image):
        return self.transform(image.convert('RGB')).unsqueeze(0)

    def predict(self, image):
        torch = self.torch
        with torch.no_grad():
            probs = torch.softmax(self.model(self.preprocess_image(image))[0], dim=0)

        scores = {}
        for idx, cat in self.label_category.items():
            scores[cat] = scores.get(cat, 0.0) + float(probs[idx])

        top5 = torch.topk(probs, 5)
        detected = [{'label': self.labels[i], 'score': round(float(p) * 100, 1)}
                    for p, i in zip(top5.values.tolist(), top5.indices.tolist())]

        best_cat, best_score = max(scores.items(), key=lambda kv: kv[1]) if scores else (None, 0.0)
        if best_cat is None or best_score < self.MIN_CONFIDENCE:
            return {
                'category': 'unknown', 'subcategory': detected[0]['label'].title(),
                'confidence': round(best_score * 100, 1),
                'disposal_instructions': ['Could not identify this confidently. Retake the photo with the item centered and well lit.'],
                'composting_tip': None, 'hazard_warning': None,
                'detected_objects': detected, 'model_version': 'mobilenet_v3_large-imagenet'
            }

        info = dict(self.get_category_info(best_cat))
        item = next((self.labels[i] for i in top5.indices.tolist() if self.label_category.get(i) == best_cat), None)
        if item:
            info['subcategory'] = item.title()
        return {
            **info,
            'confidence': round(best_score * 100, 1),
            'category_scores': {k: round(v * 100, 1) for k, v in sorted(scores.items(), key=lambda kv: -kv[1])},
            'detected_objects': detected,
            'model_version': 'mobilenet_v3_large-imagenet'
        }

    def get_category_info(self, category_name):
        """Get detailed info about a waste category"""
        for cat in self.categories:
            if cat['category'] == category_name:
                return cat
        return None
    

